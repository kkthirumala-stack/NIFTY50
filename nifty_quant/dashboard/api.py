"""
Real-time Dashboard API
Standalone FastAPI server for monitoring and controlling the trading system
"""
try:
    from fastapi import FastAPI, WebSocket, HTTPException, Query, Depends
    from fastapi.responses import HTMLResponse, JSONResponse
    from fastapi.middleware.cors import CORSMiddleware
    from pydantic import BaseModel, Field
    FASTAPI_AVAILABLE = True
except ImportError:
    FASTAPI_AVAILABLE = False
    BaseModel = object
    Field = lambda *args, **kwargs: None

from typing import Dict, List, Optional, Any
from datetime import datetime, date, timedelta
from dataclasses import dataclass, asdict
import asyncio
import json
import logging

from ..config.models import TradeRecord, BacktestResult, MarketData, MultiLegPosition
from ..analytics.greeks import GreeksEngine
from ..analytics.regime import RegimeDetector
from ..analytics.reporting import PerformanceAnalyzer, create_report_generator, create_plot_generator
from ..bots.manager import MultiBotManager, BotConfig, BotState, BotStatus
from ..config.settings import SETTINGS

logger = logging.getLogger(__name__)


# Pydantic models for API
class TradeResponse(BaseModel):
    entry_time: str
    exit_time: str
    pnl: float
    return_pct: float
    strategy: str
    exit_reason: str
    holding_days: int
    win: bool


class PositionResponse(BaseModel):
    strategy_type: str
    entry_time: str
    current_pnl: float
    unrealized_pnl: float
    net_premium: float
    max_profit: float
    max_loss: float
    delta: float
    gamma: float
    theta: float
    vega: float
    dte: int


class EquityPoint(BaseModel):
    timestamp: str
    equity: float
    drawdown: float


class MetricsResponse(BaseModel):
    total_return_pct: float
    cagr: float
    sharpe_ratio: float
    sortino_ratio: float
    calmar_ratio: float
    max_drawdown_pct: float
    win_rate: float
    profit_factor: float
    total_trades: int
    expectancy: float


class BotStatusResponse(BaseModel):
    bot_id: str
    name: str
    status: str
    capital: float
    daily_pnl: float
    total_pnl: float
    trades_today: int
    positions: int
    last_heartbeat: Optional[str]
    last_error: Optional[str]


class BacktestRequest(BaseModel):
    symbol: str = "NIFTY"
    start_date: str
    end_date: str
    strategy: str = "iron_condor"
    strategy_params: Dict = {}
    capital: float = 10_00_000
    data_source: str = "mock"


class OptimizationRequest(BaseModel):
    strategy: str
    metric: str = "sharpe"
    population_size: int = 30
    generations: int = 20


class DashboardAPI:
    """Real-time Dashboard API Server"""
    
    def __init__(
        self,
        multi_bot_manager: MultiBotManager = None,
        greeks_engine: GreeksEngine = None,
        regime_detector: RegimeDetector = None,
        data_manager = None
    ):
        if not FASTAPI_AVAILABLE:
            raise RuntimeError("FastAPI not available. Install: pip install fastapi uvicorn")
        
        self.multi_bot = multi_bot_manager
        self.greeks_engine = greeks_engine
        self.regime_detector = regime_detector
        self.data_manager = data_manager
        
        self.app = FastAPI(
            title="Nifty Quant Dashboard API",
            description="Real-time trading system dashboard",
            version="1.0.0"
        )
        
        # CORS for web frontend
        self.app.add_middleware(
            CORSMiddleware,
            allow_origins=["*"],
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )
        
        self._setup_routes()
    
    def _setup_routes(self):
        """Setup API routes"""
        
        @self.app.get("/")
        async def root():
            return {"message": "Nifty Quant Dashboard API", "version": "1.0.0"}
        
        @self.app.get("/health")
        async def health():
            return {"status": "healthy", "timestamp": datetime.now().isoformat()}
        
        # ============ System Overview ============
        @self.app.get("/api/system/status")
        async def system_status():
            bots = {}
            if self.multi_bot:
                for bot_id, bot in self.multi_bot.bots.items():
                    bots[bot_id] = {
                        "name": bot.config.name,
                        "status": bot.state.status.value,
                        "daily_pnl": bot.state.daily_pnl,
                        "total_pnl": bot.state.total_pnl,
                        "trades_today": bot.state.trades_today,
                        "positions": len(bot.state.current_positions)
                    }
            
            return {
                "timestamp": datetime.now().isoformat(),
                "bots": bots,
                "total_bots": len(bots),
                "running_bots": sum(1 for b in bots.values() if b["status"] == "running")
            }
        
        # ============ Bot Management ============
        @self.app.get("/api/bots")
        async def list_bots():
            if not self.multi_bot:
                return {"bots": []}
            
            return {
                "bots": [
                    {
                        "bot_id": bot_id,
                        "name": bot.config.name,
                        "strategy": bot.config.strategy_template,
                        "symbol": bot.config.symbol,
                        "capital": bot.config.capital,
                        "status": bot.state.status.value,
                        "daily_pnl": bot.state.daily_pnl,
                        "total_pnl": bot.state.total_pnl,
                        "trades_today": bot.state.trades_today,
                        "positions": len(bot.state.current_positions),
                        "enabled": bot.config.enabled,
                        "paper_trading": bot.config.paper_trading,
                        "last_heartbeat": bot.state.last_heartbeat.isoformat() if bot.state.last_heartbeat else None
                    }
                    for bot_id, bot in self.multi_bot.bots.items()
                ]
            }
        
        @self.app.post("/api/bots")
        async def create_bot(config: dict):
            if not self.multi_bot:
                raise HTTPException(503, "Multi-bot manager not available")
            
            bot_id = config.get("bot_id") or f"bot_{len(self.multi_bot.bots) + 1}"
            bot_config = BotConfig(
                bot_id=bot_id,
                name=config.get("name", f"Bot-{bot_id}"),
                strategy_template=config.get("strategy_template", "iron_condor"),
                strategy_params=config.get("strategy_params", {}),
                symbol=config.get("symbol", "NIFTY"),
                capital=config.get("capital", 10_00_000),
                schedule=config.get("schedule", "09:15-15:30"),
                paper_trading=config.get("paper_trading", True),
                enabled=config.get("enabled", True)
            )
            
            await self.multi_bot.add_bot(bot_config)
            return {"bot_id": bot_id, "status": "created"}
        
        @self.app.post("/api/bots/{bot_id}/start")
        async def start_bot(bot_id: str):
            if not self.multi_bot or bot_id not in self.multi_bot.bots:
                raise HTTPException(404, "Bot not found")
            await self.multi_bot.bots[bot_id].start()
            return {"status": "started", "bot_id": bot_id}
        
        @self.app.post("/api/bots/{bot_id}/stop")
        async def stop_bot(bot_id: str):
            if not self.multi_bot or bot_id not in self.multi_bot.bots:
                raise HTTPException(404, "Bot not found")
            await self.multi_bot.bots[bot_id].stop()
            return {"status": "stopped", "bot_id": bot_id}
        
        @self.app.post("/api/bots/{bot_id}/pause")
        async def pause_bot(bot_id: str):
            if not self.multi_bot or bot_id not in self.multi_bot.bots:
                raise HTTPException(404, "Bot not found")
            await self.multi_bot.bots[bot_id].pause()
            return {"status": "paused", "bot_id": bot_id}
        
        @self.app.delete("/api/bots/{bot_id}")
        async def delete_bot(bot_id: str):
            if not self.multi_bot:
                raise HTTPException(503, "Multi-bot manager not available")
            await self.multi_bot.remove_bot(bot_id)
            return {"status": "deleted", "bot_id": bot_id}
        
        # ============ Positions & Trades ============
        @self.app.get("/api/bots/{bot_id}/positions")
        async def get_positions(bot_id: str):
            if not self.multi_bot or bot_id not in self.multi_bot.bots:
                raise HTTPException(404, "Bot not found")
            
            bot = self.multi_bot.bots[bot_id]
            positions = []
            
            for pos in bot.state.current_positions:
                # Calculate current Greeks
                delta = pos.delta
                gamma = pos.gamma
                theta = pos.theta
                vega = pos.vega
                
                # DTE
                dte = min(
                    (leg.contract.expiry - date.today()).days
                    for leg in pos.legs
                )
                
                positions.append({
                    "strategy": pos.strategy_type,
                    "entry_time": pos.entry_time.isoformat(),
                    "entry_spot": pos.entry_spot,
                    "current_pnl": pos.current_pnl,
                    "unrealized_pnl": pos.unrealized_pnl,
                    "net_premium": pos.net_premium,
                    "max_profit": pos.max_profit,
                    "max_loss": pos.max_loss,
                    "delta": delta,
                    "gamma": gamma,
                    "theta": theta,
                    "vega": vega,
                    "dte": dte,
                    "legs": [
                        {
                            "symbol": leg.contract.symbol,
                            "expiry": leg.contract.expiry.isoformat(),
                            "strike": leg.contract.strike,
                            "type": leg.contract.option_type.value,
                            "side": leg.side.name,
                            "qty": leg.quantity,
                            "entry_price": leg.entry_price,
                            "current_price": leg.current_price,
                            "pnl": leg.unrealized_pnl
                        }
                        for leg in pos.legs
                    ]
                })
            
            return {"positions": positions}
        
        @self.app.get("/api/bots/{bot_id}/trades")
        async def get_trades(
            bot_id: str,
            limit: int = Query(100, ge=1, le=1000),
            offset: int = Query(0, ge=0)
        ):
            # In a real implementation, this would query a database
            # For now, return mock data
            return {
                "trades": [],
                "total": 0,
                "limit": limit,
                "offset": offset
            }
        
        # ============ Risk & Greeks ============
        @self.app.get("/api/bots/{bot_id}/risk")
        async def get_risk(bot_id: str):
            if not self.multi_bot or bot_id not in self.multi_bot.bots:
                raise HTTPException(404, "Bot not found")
            
            bot = self.multi_bot.bots[bot_id]
            
            # Aggregate Greeks across all positions
            total_delta = sum(p.delta for p in bot.state.current_positions)
            total_gamma = sum(p.gamma for p in bot.state.current_positions)
            total_theta = sum(p.theta for p in bot.state.current_positions)
            total_vega = sum(p.vega for p in bot.state.current_positions)
            
            # Portfolio risk metrics
            total_exposure = sum(
                abs(p.net_premium) for p in bot.state.current_positions
            )
            
            return {
                "total_delta": total_delta,
                "total_gamma": total_gamma,
                "total_theta": total_theta,
                "total_vega": total_vega,
                "total_exposure": total_exposure,
                "capital": bot.config.capital,
                "daily_pnl": bot.state.daily_pnl,
                "total_pnl": bot.state.total_pnl,
                "margin_used_pct": 0.0,  # Would calculate from broker
                "var_95": 0.0,  # Would calculate from positions
                "max_drawdown_today": 0.0
            }
        
        @self.app.get("/api/bots/{bot_id}/greeks")
        async def get_greeks(bot_id: str):
            if not self.multi_bot or bot_id not in self.multi_bot.bots:
                raise HTTPException(404, "Bot not found")
            
            bot = self.multi_bot.bots[bot_id]
            
            greeks_by_position = []
            for pos in bot.state.current_positions:
                greeks_by_position.append({
                    "strategy": pos.strategy_type,
                    "delta": pos.delta,
                    "gamma": pos.gamma,
                    "theta": pos.theta,
                    "vega": pos.vega,
                    "vanna": 0.0,  # Would calculate
                    "charm": 0.0   # Would calculate
                })
            
            return {
                "positions": greeks_by_position,
                "portfolio": {
                    "delta": sum(p.delta for p in bot.state.current_positions),
                    "gamma": sum(p.gamma for p in bot.state.current_positions),
                    "theta": sum(p.theta for p in bot.state.current_positions),
                    "vega": sum(p.vega for p in bot.state.current_positions)
                }
            }
        
        # ============ Market Data ============
        @self.app.get("/api/market/snapshot")
        async def market_snapshot(symbol: str = "NIFTY"):
            if not self.data_manager:
                raise HTTPException(503, "Data manager not available")
            
            # Get latest chain
            expiries = self.data_manager.get_expiries(
                symbol, date.today(), date.today() + timedelta(days=60)
            )
            if not expiries:
                raise HTTPException(404, "No expiries found")
            
            target_expiry = min(
                [e for e in expiries if e > date.today()],
                key=lambda e: (e - date.today()).days
            )
            
            chain = self.data_manager.get_chain_at(symbol, target_expiry, datetime.now())
            
            # Get ATM strikes
            atm = chain.get_atm_strike()
            
            # Get key strikes
            key_strikes = [atm - 200, atm - 100, atm, atm + 100, atm + 200]
            
            chain_data = {}
            for strike in key_strikes:
                for opt_type in ["CE", "PE"]:
                    key = f"{symbol}_{target_expiry}_{strike}_{opt_type}"
                    if key in chain.contracts:
                        q = chain.contracts[key]
                        chain_data[f"{opt_type}_{strike}"] = {
                            "strike": strike,
                            "type": opt_type,
                            "price": q.mid,
                            "iv": q.implied_volatility,
                            "delta": q.delta,
                            "gamma": q.gamma,
                            "theta": q.theta,
                            "vega": q.vega,
                            "oi": q.open_interest,
                            "volume": q.volume
                        }
            
            return {
                "symbol": symbol,
                "spot": chain.spot_price,
                "atm": atm,
                "vix": chain.india_vix,
                "timestamp": chain.timestamp.isoformat(),
                "expiry": target_expiry.isoformat(),
                "dte": (target_expiry - date.today()).days,
                "chain": chain_data
            }
        
        @self.app.get("/api/market/regime")
        async def market_regime(symbol: str = "NIFTY"):
            if not self.data_manager or not self.regime_detector:
                raise HTTPException(503, "Regime detector not available")
            
            expiries = self.data_manager.get_expiries(
                symbol, date.today(), date.today() + timedelta(days=60)
            )
            target_expiry = min([e for e in expiries if e > date.today()])
            
            chain = self.data_manager.get_chain_at(symbol, target_expiry, datetime.now())
            
            signal = self.regime_detector.detect_regime(
                chain, chain.spot_price, chain.india_vix or 15.0,
                1.0, 0.15, datetime.now()
            )
            
            recommendations = self.regime_detector.get_regime_for_strategy(signal)
            
            return {
                "regime": signal.regime.value,
                "confidence": signal.confidence,
                "gex_flip": signal.gex_flip,
                "total_gex": signal.total_gex,
                "vix": signal.vix,
                "distance_to_flip_pct": signal.distance_to_flip_pct,
                "recommendations": recommendations
            }
        
        # ============ Backtesting ============
        @self.app.post("/api/backtest")
        async def run_backtest(request: BacktestRequest):
            # This would run a full backtest - simplified for API
            return {
                "status": "accepted",
                "message": "Backtest queued. Use WebSocket for progress updates.",
                "task_id": "backtest_" + datetime.now().strftime("%Y%m%d_%H%M%S")
            }
        
        @self.app.post("/api/optimize")
        async def run_optimization(request: OptimizationRequest):
            return {
                "status": "accepted",
                "message": "Optimization queued.",
                "task_id": "opt_" + datetime.now().strftime("%Y%m%d_%H%M%S")
            }
        
        # ============ WebSocket ============
        @self.app.websocket("/ws")
        async def websocket_endpoint(websocket: WebSocket):
            await websocket.accept()
            try:
                while True:
                    # Send system updates
                    data = await self._get_ws_update()
                    await websocket.send_json(data)
                    await asyncio.sleep(5)
            except:
                pass
        
        async def _get_ws_update(self):
            """Get data for WebSocket updates"""
            bots_data = {}
            if self.multi_bot:
                for bot_id, bot in self.multi_bot.bots.items():
                    bots_data[bot_id] = {
                        "name": bot.config.name,
                        "status": bot.state.status.value,
                        "daily_pnl": bot.state.daily_pnl,
                        "total_pnl": bot.state.total_pnl,
                        "positions": len(bot.state.current_positions)
                    }
            
            return {
                "type": "update",
                "timestamp": datetime.now().isoformat(),
                "bots": bots_data,
                "market": await self._get_market_ws()
            }
        
        async def _get_market_ws(self):
            """Get market data for WebSocket"""
            if not self.data_manager:
                return {}
            
            try:
                expiries = self.data_manager.get_expiries(
                    "NIFTY", date.today(), date.today() + timedelta(days=60)
                )
                target_expiry = min([e for e in expiries if e > date.today()])
                chain = self.data_manager.get_chain_at("NIFTY", target_expiry, datetime.now())
                
                return {
                    "spot": chain.spot_price,
                    "atm": chain.get_atm_strike(),
                    "vix": chain.india_vix,
                    "timestamp": datetime.now().isoformat()
                }
            except:
                return {}
    
    def run(self, host: str = "0.0.0.0", port: int = 8000):
        """Run the API server"""
        import uvicorn
        uvicorn.run(self.app, host=host, port=port)


# Standalone dashboard HTML
DASHBOARD_HTML = """
<!DOCTYPE html>
<html>
<head>
    <title>Nifty Quant Dashboard</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
        * { box-sizing: border-box; }
        body { font-family: 'Segoe UI', sans-serif; margin: 0; background: #0d1117; color: #c9d1d9; }
        .header { background: #161b22; padding: 1rem 2rem; border-bottom: 1px solid #30363d; display: flex; justify-content: space-between; align-items: center; }
        .header h1 { margin: 0; color: #58a6ff; font-size: 1.5rem; }
        .status-badge { padding: 0.25rem 0.75rem; border-radius: 9999px; font-size: 0.75rem; font-weight: 600; }
        .status-running { background: #238636; color: #fff; }
        .status-stopped { background: #8b949e; color: #fff; }
        .status-error { background: #da3633; color: #fff; }
        .container { display: grid; grid-template-columns: 300px 1fr; min-height: calc(100vh - 60px); }
        .sidebar { background: #161b22; border-right: 1px solid #30363d; padding: 1rem; overflow-y: auto; }
        .main { padding: 1.5rem; overflow-y: auto; }
        .card { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 1.25rem; margin-bottom: 1rem; }
        .card h3 { margin: 0 0 1rem 0; color: #58a6ff; font-size: 1rem; }
        .metric-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0.75rem; }
        .metric { background: #0d1117; border: 1px solid #30363d; border-radius: 6px; padding: 1rem; }
        .metric-value { font-size: 1.5rem; font-weight: 600; color: #58a6ff; }
        .metric-label { font-size: 0.75rem; color: #8b949e; margin-top: 0.25rem; }
        .metric-value.positive { color: #3fb950; }
        .metric-value.negative { color: #f85149; }
        .btn { padding: 0.5rem 1rem; border: none; border-radius: 6px; cursor: pointer; font-weight: 500; transition: all 0.2s; }
        .btn-primary { background: #238636; color: #fff; }
        .btn-primary:hover { background: #2ea043; }
        .btn-danger { background: #da3633; color: #fff; }
        .btn-danger:hover { background: #f85149; }
        .btn-secondary { background: #21262d; color: #c9d1d9; border: 1px solid #30363d; }
        .btn-secondary:hover { background: #30363d; }
        .bot-list { display: flex; flex-direction: column; gap: 0.5rem; }
        .bot-item { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 1rem; }
        .bot-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; }
        .bot-name { font-weight: 600; }
        .bot-metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; font-size: 0.875rem; }
        .log-panel { background: #0d1117; border: 1px solid #30363d; border-radius: 6px; height: 300px; overflow-y: auto; padding: 1rem; font-family: monospace; font-size: 0.8rem; }
        .log-entry { padding: 0.25rem 0; border-bottom: 1px solid #21262d; }
        .log-entry:last-child { border-bottom: none; }
        .log-time { color: #8b949e; }
        .log-msg { color: #c9d1d9; }
        .log-success { color: #3fb950; }
        .log-error { color: #f85149; }
        .tabs { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
        .tab { padding: 0.5rem 1rem; background: #161b22; border: 1px solid #30363d; border-radius: 6px 6px 0 0; cursor: pointer; }
        .tab.active { background: #0d1117; border-bottom-color: #0d1117; color: #58a6ff; }
        .tab-content { display: none; }
        .tab-content.active { display: block; }
        .position-row { display: grid; grid-template-columns: 100px 80px 80px 80px 80px 80px 80px 1fr; gap: 0.5rem; padding: 0.5rem; background: #161b22; border-radius: 4px; margin-bottom: 0.5rem; font-size: 0.85rem; }
        .position-header { background: #21262d; font-weight: 600; color: #8b949e; }
        .chain-table { width: 100%; border-collapse: collapse; font-size: 0.8rem; }
        .chain-table th, .chain-table td { padding: 0.5rem; text-align: right; border-bottom: 1px solid #21262d; }
        .chain-table th { text-align: left; color: #8b949e; font-weight: 500; }
        .chain-table tr:hover { background: #161b22; }
    </style>
</head>
<body>
    <div class="header">
        <h1>📊 Nifty Quant Dashboard</h1>
        <div>
            <span id="connection-status" class="status-badge status-stopped">Disconnected</span>
        </div>
    </div>
    <div class="container">
        <div class="sidebar">
            <div class="card">
                <h3>🤖 Bots</h3>
                <div class="bot-list" id="bot-list">
                    <div style="color: #8b949e; text-align: center; padding: 2rem;">Loading bots...</div>
                </div>
            </div>
            <div class="card">
                <h3>⚙️ Create Bot</h3>
                <div style="display: flex; flex-direction: column; gap: 0.5rem;">
                    <input id="bot-name" placeholder="Bot Name" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                    <select id="bot-strategy" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                        <option value="iron_condor">Iron Condor</option>
                        <option value="iron_butterfly">Iron Butterfly</option>
                        <option value="short_straddle">Short Straddle</option>
                        <option value="short_strangle">Short Strangle</option>
                        <option value="jade_lizard">Jade Lizard</option>
                        <option value="symmetric_12leg_workbench">12-Leg Workbench</option>
                    </select>
                    <input id="bot-capital" type="number" placeholder="Capital (₹)" value="1000000" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                    <button class="btn btn-primary" onclick="createBot()">Create Bot</button>
                </div>
            </div>
        </div>
        <div class="main">
            <div class="tabs">
                <button class="tab active" onclick="showTab('overview')">Overview</button>
                <button class="tab" onclick="showTab('positions')">Positions</button>
                <button class="tab" onclick="showTab('risk')">Risk & Greeks</button>
                <button class="tab" onclick="showTab('market')">Market</button>
                <button class="tab" onclick="showTab('backtest')">Backtest</button>
            </div>
            
            <div id="tab-overview" class="tab-content active">
                <div class="metric-grid" id="overview-metrics">
                    <div class="metric"><div class="metric-value" id="total-pnl">0</div><div class="metric-label">Total P&L</div></div>
                    <div class="metric"><div class="metric-value" id="daily-pnl">0</div><div class="metric-label">Daily P&L</div></div>
                    <div class="metric"><div class="metric-value" id="total-trades">0</div><div class="metric-label">Trades Today</div></div>
                    <div class="metric"><div class="metric-value" id="open-positions">0</div><div class="metric-label">Open Positions</div></div>
                    <div class="metric"><div class="metric-value" id="win-rate">0%</div><div class="metric-label">Win Rate</div></div>
                    <div class="metric"><div class="metric-value" id="sharpe">0</div><div class="metric-label">Sharpe</div></div>
                </div>
                
                <div class="card" style="margin-top: 1rem;">
                    <h3>📈 Equity Curve</h3>
                    <canvas id="equity-chart" height="300"></canvas>
                </div>
            </div>
            
            <div id="tab-positions" class="tab-content">
                <div class="card">
                    <h3>📋 Open Positions</h3>
                    <div class="position-row position-header">
                        <div>Strategy</div><div>Entry</div><div>Spot</div><div>P&L</div><div>Delta</div><div>Gamma</div><div>Theta</div><div>Actions</div>
                    </div>
                    <div id="positions-list">
                        <div style="text-align: center; color: #8b949e; padding: 2rem;">No open positions</div>
                    </div>
                </div>
            </div>
            
            <div id="tab-risk" class="tab-content">
                <div class="metric-grid">
                    <div class="metric"><div class="metric-value" id="port-delta">0</div><div class="metric-label">Portfolio Delta</div></div>
                    <div class="metric"><div class="metric-value" id="port-gamma">0</div><div class="metric-label">Portfolio Gamma</div></div>
                    <div class="metric"><div class="metric-value" id="port-theta">0</div><div class="metric-label">Portfolio Theta</div></div>
                    <div class="metric"><div class="metric-value" id="port-vega">0</div><div class="metric-label">Portfolio Vega</div></div>
                    <div class="metric"><div class="metric-value" id="port-exposure">0</div><div class="metric-label">Total Exposure</div></div>
                    <div class="metric"><div class="metric-value" id="var-95">0</div><div class="metric-label">VaR 95%</div></div>
                </div>
                
                <div class="card" style="margin-top: 1rem;">
                    <h3>Position Greeks</h3>
                    <div class="position-row position-header">
                        <div>Strategy</div><div>Delta</div><div>Gamma</div><div>Theta</div><div>Vega</div><div>Vanna</div><div>Charm</div><div></div>
                    </div>
                    <div id="greeks-list"></div>
                </div>
            </div>
            
            <div id="tab-market" class="tab-content">
                <div class="metric-grid">
                    <div class="metric"><div class="metric-value" id="mkt-spot">0</div><div class="metric-label">NIFTY Spot</div></div>
                    <div class="metric"><div class="metric-value" id="mkt-atm">0</div><div class="metric-label">ATM Strike</div></div>
                    <div class="metric"><div class="metric-value" id="mkt-vix">0</div><div class="metric-label">India VIX</div></div>
                    <div class="metric"><div class="metric-value" id="mkt-regime">-</div><div class="metric-label">Regime</div></div>
                </div>
                
                <div class="card">
                    <h3>Option Chain (Key Strikes)</h3>
                    <table class="chain-table">
                        <thead>
                            <tr><th>Strike</th><th>CE Price</th><th>CE IV</th><th>CE Delta</th><th>PE Price</th><th>PE IV</th><th>PE Delta</th></tr>
                        </thead>
                        <tbody id="chain-body"></tbody>
                    </table>
                </div>
                
                <div class="card">
                    <h3>Regime Analysis</h3>
                    <div id="regime-info">Loading...</div>
                </div>
            </div>
            
            <div id="tab-backtest" class="tab-content">
                <div class="card">
                    <h3>🔬 Run Backtest</h3>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem; margin-bottom: 1rem;">
                        <input id="bt-symbol" placeholder="Symbol" value="NIFTY" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                        <input id="bt-start" type="date" value="2023-01-01" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                        <input id="bt-end" type="date" value="2024-12-31" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                        <select id="bt-strategy" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                            <option value="iron_condor">Iron Condor</option>
                            <option value="iron_butterfly">Iron Butterfly</option>
                            <option value="short_straddle">Short Straddle</option>
                            <option value="short_strangle">Short Strangle</option>
                            <option value="jade_lizard">Jade Lizard</option>
                        </select>
                        <input id="bt-capital" type="number" placeholder="Capital" value="1000000" style="padding: 0.5rem; background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #c9d1d9;">
                    </div>
                    <button class="btn btn-primary" onclick="runBacktest()">Run Backtest</button>
                    <div id="bt-result" style="margin-top: 1rem; display: none;"></div>
                </div>
            </div>
            
            <div class="card" style="margin-top: 1rem;">
                <h3>📋 System Log</h3>
                <div class="log-panel" id="log-panel"></div>
            </div>
        </div>
    </div>
    
    <script>
        // Chart.js for equity curve
        let equityChart = null;
        let ws = null;
        const logPanel = document.getElementById('log-panel');
        
        function addLog(msg, type = '') {
            const entry = document.createElement('div');
            entry.className = `log-entry ${type}`;
            entry.innerHTML = `<span class="log-time">[${new Date().toLocaleTimeString()}]</span> <span class="log-msg ${type}">${msg}</span>`;
            logPanel.insertBefore(entry, logPanel.firstChild);
            if (logPanel.children.length > 100) logPanel.removeChild(logPanel.lastChild);
        }
        
        function showTab(tabName) {
            document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
            event.target.classList.add('active');
            document.getElementById('tab-' + tabName).classList.add('active');
        }
        
        function connectWS() {
            ws = new WebSocket(`ws://${location.host}/ws`);
            ws.onopen = () => {
                document.getElementById('connection-status').textContent = 'Connected';
                document.getElementById('connection-status').className = 'status-badge status-running';
                addLog('WebSocket connected', 'success');
            };
            ws.onmessage = (event) => {
                const data = JSON.parse(event.data);
                if (data.type === 'update') {
                    updateDashboard(data);
                }
            };
            ws.onclose = () => {
                document.getElementById('connection-status').textContent = 'Disconnected';
                document.getElementById('connection-status').className = 'status-badge status-stopped';
                addLog('WebSocket disconnected', 'error');
                setTimeout(connectWS, 5000);
            };
            ws.onerror = () => addLog('WebSocket error', 'error');
        }
        
        function updateDashboard(data) {
            // Update overview metrics
            let totalPnL = 0, dailyPnL = 0, totalTrades = 0, openPos = 0;
            for (const [id, bot] of Object.entries(data.bots)) {
                dailyPnL += bot.daily_pnl;
                totalPnL += bot.total_pnl;
                openPos += bot.positions;
            }
            
            document.getElementById('total-pnl').textContent = formatCurrency(totalPnL);
            document.getElementById('total-pnl').className = `metric-value ${totalPnL >= 0 ? 'positive' : 'negative'}`;
            document.getElementById('daily-pnl').textContent = formatCurrency(dailyPnL);
            document.getElementById('daily-pnl').className = `metric-value ${dailyPnL >= 0 ? 'positive' : 'negative'}`;
            document.getElementById('open-positions').textContent = openPos;
            
            // Update bot list
            renderBots(data.bots);
            
            // Update market data
            if (data.market) {
                document.getElementById('mkt-spot').textContent = formatNumber(data.market.spot);
                document.getElementById('mkt-atm').textContent = data.market.atm;
                document.getElementById('mkt-vix').textContent = data.market.vix.toFixed(1);
            }
        }
        
        function renderBots(bots) {
            const container = document.getElementById('bot-list');
            container.innerHTML = '';
            for (const [id, bot] of Object.entries(bots)) {
                const div = document.createElement('div');
                div.className = `bot-item`;
                div.innerHTML = `
                    <div class="bot-header">
                        <div class="bot-name">${bot.name} <span class="status-badge ${bot.status === 'running' ? 'status-running' : bot.status === 'error' ? 'status-error' : 'status-stopped'}">${bot.status}</span></div>
                    </div>
                    <div class="bot-metrics">
                        <div>Daily: <span class="${bot.daily_pnl >= 0 ? 'positive' : 'negative'}">${formatCurrency(bot.daily_pnl)}</span></div>
                        <div>Total: <span class="${bot.total_pnl >= 0 ? 'positive' : 'negative'}">${formatCurrency(bot.total_pnl)}</span></div>
                        <div>Trades: ${bot.trades_today}</div>
                        <div>Pos: ${bot.positions}</div>
                    </div>
                    <div style="display: flex; gap: 0.5rem; margin-top: 0.5rem;">
                        <button class="btn btn-primary btn-sm" onclick="controlBot('${id}', 'start')" ${bot.status === 'running' ? 'disabled' : ''}>Start</button>
                        <button class="btn btn-danger btn-sm" onclick="controlBot('${id}', 'stop')" ${bot.status === 'stopped' ? 'disabled' : ''}>Stop</button>
                    </div>
                `;
                container.appendChild(div);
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
        
        async function createBot() {
            const name = document.getElementById('bot-name').value;
            const strategy = document.getElementById('bot-strategy').value;
            const capital = document.getElementById('bot-capital').value;
            
            try {
                const res = await fetch('/api/bots', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name, strategy_template: strategy, capital: parseInt(capital) })
                });
                const data = await res.json();
                addLog(`Bot created: ${data.bot_id}`, 'success');
                document.getElementById('bot-name').value = '';
            } catch (e) {
                addLog(`Error: ${e}`, 'error');
            }
        }
        
        async function runBacktest() {
            const btn = event.target;
            btn.disabled = true;
            btn.textContent = 'Running...';
            
            const payload = {
                symbol: document.getElementById('bt-symbol').value,
                start_date: document.getElementById('bt-start').value,
                end_date: document.getElementById('bt-end').value,
                strategy: document.getElementById('bt-strategy').value,
                capital: parseInt(document.getElementById('bt-capital').value)
            };
            
            try {
                const res = await fetch('/api/backtest', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json();
                document.getElementById('bt-result').style.display = 'block';
                document.getElementById('bt-result').innerHTML = `<pre>${JSON.stringify(data, null, 2)}</pre>`;
                addLog(`Backtest started: ${data.task_id}`, 'success');
            } catch (e) {
                addLog(`Error: ${e}`, 'error');
            }
            btn.disabled = false;
            btn.textContent = 'Run Backtest';
        }
        
        function formatCurrency(val) {
            const sign = val >= 0 ? '+' : '';
            return sign + '₹' + val.toLocaleString(undefined, {maximumFractionDigits: 0});
        }
        
        function formatNumber(val) {
            return val.toLocaleString(undefined, {maximumFractionDigits: 2});
        }
        
        // Initialize
        connectWS();
        addLog('Dashboard initialized', 'success');
        
        // Load initial data
        fetch('/api/bots').then(r => r.json()).then(d => {
            renderBots(d.bots || {});
        });
        fetch('/api/market/snapshot').then(r => r.json()).then(d => {
            document.getElementById('mkt-spot').textContent = formatNumber(d.spot);
            document.getElementById('mkt-atm').textContent = d.atm;
            document.getElementById('mkt-vix').textContent = d.vix.toFixed(1);
            renderChain(d.chain);
            renderRegime(d);
        });
        fetch('/api/market/regime').then(r => r.json()).then(d => {
            document.getElementById('mkt-regime').textContent = d.regime;
            document.getElementById('regime-info').innerHTML = `
                <div class="metric-grid" style="margin-top: 1rem;">
                    <div class="metric"><div class="metric-value">${d.regime}</div><div class="metric-label">Regime</div></div>
                    <div class="metric"><div class="metric-value">${(d.confidence*100).toFixed(0)}%</div><div class="metric-label">Confidence</div></div>
                    <div class="metric"><div class="metric-value">${d.distance_to_flip_pct.toFixed(2)}%</div><div class="metric-label">Dist to Flip</div></div>
                </div>
                <div style="margin-top: 1rem; padding: 1rem; background: #161b22; border-radius: 4px;">
                    <strong>Preferred Strategies:</strong> ${d.recommendations.preferred_strategies.join(', ')}<br>
                    <strong>Avoid:</strong> ${d.recommendations.avoid_strategies.join(', ')}<br>
                    <strong>Position Sizing:</strong> ${d.recommendations.position_sizing}<br>
                    <strong>Notes:</strong> ${d.recommendations.notes}
                </div>
            `;
        });
        
        function renderChain(chain) {
            const tbody = document.getElementById('chain-body');
            tbody.innerHTML = '';
            for (const [key, data] of Object.entries(chain)) {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td>${data.strike}</td>
                    <td>${data.price?.toFixed(2) || '-'}</td>
                    <td>${(data.iv*100).toFixed(1)}%</td>
                    <td>${data.delta?.toFixed(3) || '-'}</td>
                    <td>${data.price?.toFixed(2) || '-'}</td>
                    <td>${(data.iv*100).toFixed(1)}%</td>
                    <td>${data.delta?.toFixed(3) || '-'}</td>
                `;
                tbody.appendChild(tr);
            }
        }
        
        function renderRegime(d) {
            // Already handled in fetch above
        }
    </script>
</body>
</html>
"""


def create_dashboard_api(
    multi_bot_manager: MultiBotManager = None,
    greeks_engine: GreeksEngine = None,
    regime_detector: RegimeDetector = None,
    data_manager = None
) -> DashboardAPI:
    """Factory function to create DashboardAPI"""
    return DashboardAPI(
        multi_bot_manager=multi_bot_manager,
        greeks_engine=greeks_engine,
        regime_detector=regime_detector,
        data_manager=data_manager
    )