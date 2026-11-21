"""
Multi-Bot Manager for Website Deployment
Manages multiple strategy bots running in parallel with web dashboard
"""
import asyncio
import json
import uuid
from typing import Dict, List, Optional, Any, Callable
from dataclasses import dataclass, field
from datetime import datetime, date
from enum import Enum
import logging
from concurrent.futures import ThreadPoolExecutor
import threading
from contextlib import asynccontextmanager

try:
    from fastapi import FastAPI, WebSocket, HTTPException, BackgroundTasks
    from fastapi.responses import HTMLResponse
    from pydantic import BaseModel
    FASTAPI_AVAILABLE = True
except ImportError:
    FASTAPI_AVAILABLE = False

from ..config.models import TradeRecord, MultiLegPosition, MarketData
from ..config.settings import SETTINGS, StrategyConfig, RiskConfig
from ..strategies.factory import StrategyFactory, create_strategy_factory, PREDEFINED_STRATEGIES
from ..strategies.engine import StrategyManager, create_strategy_manager
from ..risk.sizing import PositionSizer, create_position_sizer
from ..analytics.regime import RegimeDetector, create_regime_detector
from ..analytics.greeks import GreeksEngine, create_greeks_engine
from ..data.provider import create_data_manager, DataManager

logger = logging.getLogger(__name__)


class BotStatus(Enum):
    STOPPED = "stopped"
    STARTING = "starting"
    RUNNING = "running"
    PAUSED = "paused"
    ERROR = "error"


@dataclass
class BotConfig:
    """Configuration for a single strategy bot"""
    bot_id: str
    name: str
    strategy_template: str
    strategy_params: Dict = field(default_factory=dict)
    symbol: str = "NIFTY"
    capital: float = 10_00_000
    risk_config: Dict = field(default_factory=dict)
    schedule: str = "09:15-15:30"  # Trading hours
    enabled: bool = True
    paper_trading: bool = True
    max_concurrent_positions: int = 1
    auto_restart: bool = True


@dataclass
class BotState:
    """Runtime state of a bot"""
    bot_id: str
    status: BotStatus = BotStatus.STOPPED
    current_positions: List = field(default_factory=list)
    daily_pnl: float = 0.0
    total_pnl: float = 0.0
    trades_today: int = 0
    last_trade_time: Optional[datetime] = None
    last_error: Optional[str] = None
    started_at: Optional[datetime] = None
    last_heartbeat: Optional[datetime] = None
    metrics: Dict = field(default_factory=dict)


class StrategyBot:
    """Individual strategy bot instance"""
    
    def __init__(
        self,
        config: BotConfig,
        data_manager: DataManager,
        greeks_engine: GreeksEngine,
        regime_detector: RegimeDetector,
        strategy_factory: StrategyFactory,
        position_sizer: PositionSizer,
        strategy_manager: StrategyManager
    ):
        self.config = config
        self.data_manager = data_manager
        self.greeks_engine = greeks_engine
        self.regime_detector = regime_detector
        self.strategy_factory = strategy_factory
        self.position_sizer = position_sizer
        self.strategy_manager = strategy_manager
        
        self.state = BotState(bot_id=config.bot_id)
        self._running = False
        self._task: Optional[asyncio.Task] = None
        self._lock = asyncio.Lock()
    
    async def start(self):
        """Start the bot"""
        async with self._lock:
            if self.state.status == BotStatus.RUNNING:
                return
            
            self.state.status = BotStatus.STARTING
            self.state.started_at = datetime.now()
            self._running = True
            
            # Start main loop
            self._task = asyncio.create_task(self._run_loop())
            self.state.status = BotStatus.RUNNING
            logger.info(f"Bot {self.config.bot_id} ({self.config.name}) started")
    
    async def stop(self):
        """Stop the bot"""
        async with self._lock:
            self._running = False
            self.state.status = BotStatus.STOPPED
            
            if self._task:
                self._task.cancel()
                try:
                    await self._task
                except asyncio.CancelledError:
                    pass
            
            logger.info(f"Bot {self.config.bot_id} stopped")
    
    async def pause(self):
        """Pause the bot"""
        self._running = False
        self.state.status = BotStatus.PAUSED
    
    async def resume(self):
        """Resume the bot"""
        if self.state.status == BotStatus.PAUSED:
            self._running = True
            self.state.status = BotStatus.RUNNING
            self._task = asyncio.create_task(self._run_loop())
    
    async def _run_loop(self):
        """Main trading loop"""
        while self._running:
            try:
                await self._process_cycle()
                await asyncio.sleep(60)  # Check every minute
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Bot {self.config.bot_id} error: {e}")
                self.state.last_error = str(e)
                self.state.status = BotStatus.ERROR
                await asyncio.sleep(60)  # Wait before retry
    
    async def _process_cycle(self):
        """Process one trading cycle"""
        now = datetime.now()
        self.state.last_heartbeat = now
        
        # Check trading hours
        if not self._is_trading_hours(now):
            return
        
        # Get market data
        try:
            chain = self.data_manager.get_chain_at(
                self.config.symbol,
                self._get_target_expiry(),
                now
            )
            market_data = self._get_market_data(chain, now)
            
            # Detect regime
            regime_signal = self.regime_detector.detect_regime(
                chain, market_data.spot, market_data.vix,
                market_data.pcr, market_data.realized_vol, now
            )
            
            # Manage existing positions
            await self._manage_positions(chain, market_data, regime_signal)
            
            # Check for new entries
            if self.config.enabled and len(self.state.current_positions) < self.config.max_concurrent_positions:
                await self._check_entry(chain, market_data, regime_signal, now)
            
            # Update metrics
            self._update_metrics()
            
        except Exception as e:
            logger.error(f"Bot {self.config.bot_id} cycle error: {e}")
            self.state.last_error = str(e)
    
    def _is_trading_hours(self, now: datetime) -> bool:
        """Check if within trading hours"""
        # Parse schedule (e.g., "09:15-15:30")
        try:
            start_str, end_str = self.config.schedule.split("-")
            start_h, start_m = map(int, start_str.split(":"))
            end_h, end_m = map(int, end_str.split(":"))
            
            current_minutes = now.hour * 60 + now.minute
            start_minutes = start_h * 60 + start_m
            end_minutes = end_h * 60 + end_m
            
            return start_minutes <= current_minutes <= end_minutes
        except:
            return True  # Default to always trading
    
    def _get_target_expiry(self) -> date:
        """Get target expiry for entry"""
        expiries = self.data_manager.get_expiries(
            self.config.symbol, date.today(), date.today() + timedelta(days=60)
        )
        today = date.today()
        valid_expiries = [e for e in expiries if e > today]
        if not valid_expiries:
            return date.today()
        # Find ~45 DTE
        return min(valid_expiries, key=lambda e: abs((e - today).days - 45))
    
    def _get_market_data(self, chain, now: datetime) -> MarketData:
        """Build market data snapshot"""
        return MarketData(
            timestamp=now,
            spot=chain.spot_price,
            vix=chain.india_vix or 15.0,
            atm_iv=chain.india_vix / 100 if chain.india_vix else 0.15,
            iv_percentile=50.0,  # Would calculate from history
            gex_total=0.0,
            gex_flip=chain.spot_price,
            dex_total=0.0,
            pcr=1.0,
            fii_oi=0.0,
            dii_oi=0.0,
            regime="NEUTRAL",
            trend="SIDEWAYS",
            realized_vol=0.15
        )
    
    async def _manage_positions(self, chain, market_data, regime_signal):
        """Manage existing positions"""
        closed = self.strategy_manager.manage_positions(chain, market_data, regime_signal)
        for pos in closed:
            # Calculate P&L
            pnl = pos.realized_pnl
            self.state.daily_pnl += pnl
            self.state.total_pnl += pnl
            self.state.trades_today += 1
            self.state.last_trade_time = datetime.now()
            
            # Remove from current positions
            self.state.current_positions = [
                p for p in self.state.current_positions if p != pos
            ]
    
    async def _check_entry(self, chain, market_data, regime_signal, now):
        """Check for new entry signals"""
        # Use predefined strategy if configured
        if self.config.strategy_template in PREDEFINED_STRATEGIES:
            predefined = PREDEFINED_STRATEGIES[self.config.strategy_template]
            position = self.strategy_factory.create_strategy(
                predefined["template"],
                chain, now,
                params={**predefined.get("params", {}), **self.config.strategy_params}
            )
        else:
            position = self.strategy_factory.create_strategy(
                self.config.strategy_template,
                chain, now,
                params=self.config.strategy_params
            )
        
        if position:
            # Size position
            sizing = self.position_sizer.calculate_size(
                position, market_data.spot, market_data.vix,
                0.0, market_data.realized_vol
            )
            
            for leg in position.legs:
                leg.quantity = sizing.lots
            
            # Update position metrics
            position.net_premium = sum(
                leg.entry_price * leg.side.value * leg.quantity for leg in position.legs
            )
            
            self.state.current_positions.append(position)
            logger.info(f"Bot {self.config.bot_id} entered position: {position.strategy_type}")


class MultiBotManager:
    """Manages multiple strategy bots"""
    
    def __init__(
        self,
        data_manager: DataManager = None,
        greeks_engine: GreeksEngine = None,
        regime_detector: RegimeDetector = None,
        strategy_factory: StrategyFactory = None,
        position_sizer: PositionSizer = None,
        strategy_manager: StrategyManager = None
    ):
        # Initialize components
        self.data_manager = data_manager or create_data_manager()
        self.greeks_engine = greeks_engine or create_greeks_engine()
        self.regime_detector = regime_detector or create_regime_detector()
        self.strategy_factory = strategy_factory or create_strategy_factory(
            self.greeks_engine
        )
        self.position_sizer = position_sizer or create_position_sizer()
        self.strategy_manager = strategy_manager or create_strategy_manager(
            self.greeks_engine, self.regime_detector
        )
        
        self.bots: Dict[str, StrategyBot] = {}
        self._lock = asyncio.Lock()
        
        # Web dashboard
        self.app = None
        if FASTAPI_AVAILABLE:
            self._create_dashboard()
    
    def _create_dashboard(self):
        """Create FastAPI dashboard"""
        self.app = FastAPI(title="Nifty Quant Bot Manager")
        
        @self.app.get("/")
        async def dashboard():
            return HTMLResponse(self._get_dashboard_html())
        
        @self.app.get("/api/bots")
        async def list_bots():
            return {
                bot_id: {
                    "name": bot.config.name,
                    "status": bot.state.status.value,
                    "capital": bot.config.capital,
                    "daily_pnl": bot.state.daily_pnl,
                    "total_pnl": bot.state.total_pnl,
                    "trades_today": bot.state.trades_today,
                    "positions": len(bot.state.current_positions),
                    "last_heartbeat": bot.state.last_heartbeat.isoformat() if bot.state.last_heartbeat else None,
                    "last_error": bot.state.last_error
                }
                for bot_id, bot in self.bots.items()
            }
        
        @self.app.post("/api/bots")
        async def create_bot(config: dict):
            bot_id = config.get("bot_id") or str(uuid.uuid4())[:8]
            bot_config = BotConfig(
                bot_id=bot_id,
                name=config.get("name", f"Bot-{bot_id}"),
                strategy_template=config.get("strategy_template", "iron_condor"),
                strategy_params=config.get("strategy_params", {}),
                symbol=config.get("symbol", "NIFTY"),
                capital=config.get("capital", 10_00_000),
                risk_config=config.get("risk_config", {}),
                schedule=config.get("schedule", "09:15-15:30"),
                paper_trading=config.get("paper_trading", True)
            )
            await self.add_bot(bot_config)
            return {"bot_id": bot_id, "status": "created"}
        
        @self.app.post("/api/bots/{bot_id}/start")
        async def start_bot(bot_id: str):
            if bot_id in self.bots:
                await self.bots[bot_id].start()
                return {"status": "started"}
            raise HTTPException(404, "Bot not found")
        
        @self.app.post("/api/bots/{bot_id}/stop")
        async def stop_bot(bot_id: str):
            if bot_id in self.bots:
                await self.bots[bot_id].stop()
                return {"status": "stopped"}
            raise HTTPException(404, "Bot not found")
        
        @self.app.websocket("/ws")
        async def websocket_endpoint(websocket: WebSocket):
            await websocket.accept()
            try:
                while True:
                    # Send updates every 5 seconds
                    await asyncio.sleep(5)
                    data = await self._get_ws_data()
                    await websocket.send_json(data)
            except:
                pass
    
    async def _get_ws_data(self):
        """Get data for WebSocket updates"""
        return {
            "timestamp": datetime.now().isoformat(),
            "bots": {
                bot_id: {
                    "name": bot.config.name,
                    "status": bot.state.status.value,
                    "daily_pnl": bot.state.daily_pnl,
                    "total_pnl": bot.state.total_pnl,
                    "positions": len(bot.state.current_positions)
                }
                for bot_id, bot in self.bots.items()
            }
        }
    
    def _get_dashboard_html(self) -> str:
        """Return dashboard HTML"""
        return """
        <!DOCTYPE html>
        <html>
        <head>
            <title>Nifty Quant Bot Manager</title>
            <style>
                body { font-family: monospace; margin: 20px; background: #1a1a2e; color: #eee; }
                h1 { color: #00d9ff; }
                .bot { background: #16213e; margin: 10px 0; padding: 15px; border-radius: 8px; border-left: 4px solid #00d9ff; }
                .bot.running { border-color: #00ff88; }
                .bot.error { border-color: #ff4444; }
                .bot.stopped { border-color: #888; }
                .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 10px; }
                .metric { background: #0f0f23; padding: 10px; border-radius: 4px; }
                .metric-value { font-size: 1.5em; font-weight: bold; color: #00d9ff; }
                .metric-label { font-size: 0.8em; color: #888; }
                button { background: #00d9ff; color: #1a1a2e; border: none; padding: 8px 16px; border-radius: 4px; cursor: pointer; margin: 5px; }
                button:hover { background: #00ffff; }
                button.stop { background: #ff4444; }
                button.stop:hover { background: #ff6666; }
                .log { background: #0f0f23; padding: 10px; height: 200px; overflow-y: auto; border-radius: 4px; font-size: 0.85em; }
                .log-entry { margin: 2px 0; }
                .log-entry.error { color: #ff4444; }
                .log-entry.success { color: #00ff88; }
            </style>
        </head>
        <body>
            <h1>🤖 Nifty Quant Multi-Bot Manager</h1>
            <div id="bots"></div>
            <h2>System Log</h2>
            <div class="log" id="log"></div>
            <script>
                const ws = new WebSocket(`ws://${location.host}/ws`);
                const botsDiv = document.getElementById('bots');
                const logDiv = document.getElementById('log');
                
                ws.onmessage = (event) => {
                    const data = JSON.parse(event.data);
                    renderBots(data.bots);
                    addLog(`[${data.timestamp}] Update received`, 'success');
                };
                
                function renderBots(bots) {
                    botsDiv.innerHTML = '';
                    for (const [id, bot] of Object.entries(bots)) {
                        const div = document.createElement('div');
                        div.className = `bot ${bot.status}`;
                        div.innerHTML = `
                            <h3>${bot.name} (${id})</h3>
                            <div class="metrics">
                                <div class="metric"><div class="metric-label">Status</div><div class="metric-value">${bot.status.toUpperCase()}</div></div>
                                <div class="metric"><div class="metric-label">Daily P&L</div><div class="metric-value">${bot.daily_pnl >= 0 ? '+' : ''}₹${bot.daily_pnl.toLocaleString()}</div></div>
                                <div class="metric"><div class="metric-label">Total P&L</div><div class="metric-value">${bot.total_pnl >= 0 ? '+' : ''}₹${bot.total_pnl.toLocaleString()}</div></div>
                                <div class="metric"><div class="metric-label">Trades Today</div><div class="metric-value">${bot.trades_today}</div></div>
                                <div class="metric"><div class="metric-label">Positions</div><div class="metric-value">${bot.positions}</div></div>
                            </div>
                            <button onclick="controlBot('${id}', 'start')" disabled="${bot.status === 'running'}">Start</button>
                            <button class="stop" onclick="controlBot('${id}', 'stop')" disabled="${bot.status === 'stopped'}">Stop</button>
                        `;
                        botsDiv.appendChild(div);
                    }
                }
                
                async function controlBot(id, action) {
                    try {
                        await fetch(`/api/bots/${id}/${action}`, { method: 'POST' });
                        addLog(`Bot ${id} ${action} requested`, 'success');
                    } catch (e) {
                        addLog(`Error: ${e}`, 'error');
                    }
                }
                
                function addLog(msg, type = '') {
                    const entry = document.createElement('div');
                    entry.className = `log-entry ${type}`;
                    entry.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
                    logDiv.insertBefore(entry, logDiv.firstChild);
                }
                
                // Initial load
                fetch('/api/bots').then(r => r.json()).then(renderBots);
            </script>
        </body>
        </html>
        """
    
    async def add_bot(self, config: BotConfig) -> StrategyBot:
        """Add a new bot"""
        async with self._lock:
            if config.bot_id in self.bots:
                raise ValueError(f"Bot {config.bot_id} already exists")
            
            bot = StrategyBot(
                config=config,
                data_manager=self.data_manager,
                greeks_engine=self.greeks_engine,
                regime_detector=self.regime_detector,
                strategy_factory=self.strategy_factory,
                position_sizer=self.position_sizer,
                strategy_manager=self.strategy_manager
            )
            self.bots[config.bot_id] = bot
            return bot
    
    async def remove_bot(self, bot_id: str):
        """Remove a bot"""
        async with self._lock:
            if bot_id in self.bots:
                await self.bots[bot_id].stop()
                del self.bots[bot_id]
    
    async def start_all(self):
        """Start all enabled bots"""
        for bot in self.bots.values():
            if bot.config.enabled:
                await bot.start()
    
    async def stop_all(self):
        """Stop all bots"""
        for bot in self.bots.values():
            await bot.stop()
    
    async def get_bot_status(self, bot_id: str) -> Optional[BotState]:
        """Get bot status"""
        if bot_id in self.bots:
            return self.bots[bot_id].state
        return None
    
    def run_dashboard(self, host: str = "0.0.0.0", port: int = 8000):
        """Run the dashboard server"""
        if not FASTAPI_AVAILABLE:
            raise RuntimeError("FastAPI not installed. Run: pip install fastapi uvicorn")
        import uvicorn
        uvicorn.run(self.app, host=host, port=port)


def create_multi_bot_manager(
    data_manager: DataManager = None,
    greeks_engine: GreeksEngine = None,
    regime_detector: RegimeDetector = None,
    strategy_factory: StrategyFactory = None,
    position_sizer: PositionSizer = None,
    strategy_manager: StrategyManager = None
) -> MultiBotManager:
    """Factory function to create MultiBotManager"""
    return MultiBotManager(
        data_manager=data_manager,
        greeks_engine=greeks_engine,
        regime_detector=regime_detector,
        strategy_factory=strategy_factory,
        position_sizer=position_sizer,
        strategy_manager=strategy_manager
    )