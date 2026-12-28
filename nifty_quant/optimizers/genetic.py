"""
Strategy Optimizer with Genetic Algorithm (adjust108 — Grok optimizer audit step 1)
Optimizes strategy parameters using evolutionary algorithms.

Safety contract (adjust108):
- DEFINED-RISK ONLY: naked/uncapped structures (short strangle, jade lizard
  with naked put, ratio spread) are refused, not optimized.
- NO SILENT MOCK: mock/synthetic data requires explicit allow_mock=True and
  every result is labelled; the default data_source is None and raises.
- Fitness is computed AFTER full Indian trading costs + slippage (enforced
  on, cannot be switched off through the optimizer), and is penalized /
  rejected on max drawdown, worst trade vs capital, and credit-to-max-loss
  when the backtest reports them.
- Walk-forward is implemented (train optimize -> test evaluate, rolling);
  it never returns a silent stub.
"""
import random
import numpy as np
from typing import Dict, List, Optional, Any, Tuple, Callable
from dataclasses import dataclass, field
from datetime import date, datetime
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import logging
from copy import deepcopy

from ..config.settings import SETTINGS, StrategyConfig
from ..backtest.engine import BacktestEngine, create_backtest_engine
from ..data.provider import create_data_manager, DataManager
from ..analytics.greeks import create_greeks_engine, GreeksEngine
from ..analytics.regime import create_regime_detector, RegimeDetector
from ..strategies.factory import create_strategy_factory, StrategyFactory
from ..risk.sizing import create_position_sizer, PositionSizer
from ..strategies.engine import create_strategy_manager, StrategyManager

logger = logging.getLogger(__name__)


@dataclass
class ParameterSpace:
    """Defines the search space for a parameter"""
    name: str
    min_val: float
    max_val: float
    param_type: type = float
    log_scale: bool = False
    choices: List = None  # For categorical parameters


@dataclass
class Individual:
    """A single individual in the population"""
    genes: Dict[str, Any]
    fitness: float = -np.inf
    metrics: Dict = field(default_factory=dict)
    generation: int = 0
    
    def mutate(self, param_spaces: Dict[str, ParameterSpace], mutation_rate: float = 0.1):
        """Mutate genes"""
        for name, space in param_spaces.items():
            if random.random() < mutation_rate:
                if space.choices:
                    self.genes[name] = random.choice(space.choices)
                elif space.param_type == int:
                    if space.log_scale:
                        log_min = np.log(space.min_val)
                        log_max = np.log(space.max_val)
                        self.genes[name] = int(np.exp(random.uniform(log_min, log_max)))
                    else:
                        self.genes[name] = random.randint(int(space.min_val), int(space.max_val))
                else:
                    if space.log_scale:
                        log_min = np.log(space.min_val)
                        log_max = np.log(space.max_val)
                        self.genes[name] = np.exp(random.uniform(log_min, log_max))
                    else:
                        self.genes[name] = random.uniform(space.min_val, space.max_val)
    
    def crossover(self, other: "Individual", param_spaces: Dict[str, ParameterSpace]) -> "Individual":
        """Create offspring via crossover"""
        child_genes = {}
        for name in self.genes:
            if random.random() < 0.5:
                child_genes[name] = self.genes[name]
            else:
                child_genes[name] = other.genes[name]
        return Individual(genes=child_genes, generation=max(self.generation, other.generation) + 1)


@dataclass
class OptimizationResult:
    """Result of optimization"""
    best_individual: Individual
    population_history: List[List[Individual]]
    best_fitness_per_gen: List[float]
    avg_fitness_per_gen: List[float]
    total_evaluations: int
    config: Dict


class GeneticOptimizer:
    """
    Genetic Algorithm optimizer for strategy parameters
    """
    
    def __init__(
        self,
        param_spaces: Dict[str, ParameterSpace],
        fitness_fn: Callable[[Dict], float],
        population_size: int = 50,
        elite_size: int = 5,
        mutation_rate: float = 0.15,
        crossover_rate: float = 0.8,
        max_generations: int = 100,
        convergence_threshold: float = 1e-6,
        n_jobs: int = 4
    ):
        self.param_spaces = param_spaces
        self.fitness_fn = fitness_fn
        self.population_size = population_size
        self.elite_size = elite_size
        self.mutation_rate = mutation_rate
        self.crossover_rate = crossover_rate
        self.max_generations = max_generations
        self.convergence_threshold = convergence_threshold
        self.n_jobs = n_jobs
        
        self.population: List[Individual] = []
        self.history: List[List[Individual]] = []
        self.best_fitness_history: List[float] = []
        self.avg_fitness_history: List[float] = []
        self.generation = 0
        self.total_evaluations = 0
    
    def initialize_population(self):
        """Create initial random population"""
        self.population = []
        for _ in range(self.population_size):
            genes = {}
            for name, space in self.param_spaces.items():
                if space.choices:
                    genes[name] = random.choice(space.choices)
                elif space.param_type == int:
                    if space.log_scale:
                        log_min = np.log(space.min_val)
                        log_max = np.log(space.max_val)
                        genes[name] = int(np.exp(random.uniform(log_min, log_max)))
                    else:
                        genes[name] = random.randint(int(space.min_val), int(space.max_val))
                else:
                    if space.log_scale:
                        log_min = np.log(space.min_val)
                        log_max = np.log(space.max_val)
                        genes[name] = np.exp(random.uniform(log_min, log_max))
                    else:
                        genes[name] = random.uniform(space.min_val, space.max_val)
            self.population.append(Individual(genes=genes, generation=0))
    
    def evaluate_population(self):
        """Evaluate fitness for all individuals"""
        if self.n_jobs is None or self.n_jobs <= 1:
            # Sequential path: fitness closures (the normal case) are not
            # picklable, so ProcessPool would fail every evaluation silently.
            for ind in self.population:
                fitness, metrics = self._evaluate_individual(ind)
                ind.fitness, ind.metrics = fitness, metrics
                self.total_evaluations += 1
            return
        # Parallel evaluation (fitness_fn must be picklable)
        with ProcessPoolExecutor(max_workers=self.n_jobs) as executor:
            futures = {
                executor.submit(self._evaluate_individual, ind): ind 
                for ind in self.population
            }
            
            for future in as_completed(futures):
                ind = futures[future]
                try:
                    fitness, metrics = future.result()
                    ind.fitness = fitness
                    ind.metrics = metrics
                    self.total_evaluations += 1
                except Exception as e:
                    logger.error(f"Evaluation error: {e}")
                    ind.fitness = -np.inf
                    ind.metrics = {}
    
    def _evaluate_individual(self, individual: Individual) -> Tuple[float, Dict]:
        """Evaluate single individual - called in worker process"""
        try:
            fitness = self.fitness_fn(individual.genes)
            # For backtest fitness, return additional metrics
            if isinstance(fitness, dict):
                return fitness.get("fitness", -np.inf), fitness
            return float(fitness), {}
        except Exception as e:
            logger.error(f"Fitness evaluation error: {e}")
            return -np.inf, {}
    
    def select_parents(self) -> List[Individual]:
        """Select parents using tournament selection"""
        parents = []
        tournament_size = 3
        
        for _ in range(self.population_size - self.elite_size):
            tournament = random.sample(self.population, min(tournament_size, len(self.population)))
            winner = max(tournament, key=lambda x: x.fitness)
            parents.append(winner)
        
        return parents
    
    def create_next_generation(self):
        """Create next generation"""
        # Sort by fitness
        self.population.sort(key=lambda x: x.fitness, reverse=True)
        
        # Keep elites
        next_gen = self.population[:self.elite_size]
        
        # Generate offspring
        parents = self.select_parents()
        
        while len(next_gen) < self.population_size:
            parent1 = random.choice(parents)
            parent2 = random.choice(parents)
            
            if random.random() < self.crossover_rate:
                child = parent1.crossover(parent2, self.param_spaces)
            else:
                child = deepcopy(parent1)
                child.generation = parent1.generation + 1
            
            child.mutate(self.param_spaces, self.mutation_rate)
            next_gen.append(child)
        
        self.population = next_gen
    
    def check_convergence(self) -> bool:
        """Check if optimization has converged"""
        if len(self.best_fitness_history) < 10:
            return False
        
        recent = self.best_fitness_history[-10:]
        improvement = max(recent) - min(recent)
        return improvement < self.convergence_threshold
    
    def optimize(self) -> OptimizationResult:
        """Run the genetic algorithm"""
        logger.info(f"Starting GA optimization: pop={self.population_size}, gens={self.max_generations}")
        
        self.initialize_population()
        
        for gen in range(self.max_generations):
            self.generation = gen
            logger.info(f"Generation {gen + 1}/{self.max_generations}")
            
            # Evaluate
            self.evaluate_population()
            
            # Track statistics
            fitnesses = [ind.fitness for ind in self.population]
            best_fitness = max(fitnesses)
            avg_fitness = np.mean(fitnesses)
            
            self.best_fitness_history.append(best_fitness)
            self.avg_fitness_history.append(avg_fitness)
            self.history.append(deepcopy(self.population))
            
            logger.info(f"  Best: {best_fitness:.4f}, Avg: {avg_fitness:.4f}")
            
            # Check convergence
            if self.check_convergence():
                logger.info(f"Converged at generation {gen + 1}")
                break
            
            # Create next generation
            self.create_next_generation()
        
        # Final evaluation
        self.population.sort(key=lambda x: x.fitness, reverse=True)
        best = self.population[0]
        
        return OptimizationResult(
            best_individual=best,
            population_history=self.history,
            best_fitness_per_gen=self.best_fitness_history,
            avg_fitness_per_gen=self.avg_fitness_history,
            total_evaluations=self.total_evaluations,
            config={
                "population_size": self.population_size,
                "elite_size": self.elite_size,
                "mutation_rate": self.mutation_rate,
                "crossover_rate": self.crossover_rate,
                "max_generations": self.max_generations,
                "param_spaces": {k: {
                    "min": v.min_val, "max": v.max_val, "type": v.param_type.__name__,
                    "log_scale": v.log_scale, "choices": v.choices
                } for k, v in self.param_spaces.items()}
            }
        )


# adjust108: only structures whose max loss is capped by long wings may be
# optimized. Naked short strangle / jade lizard (naked put) / ratio spread
# (uncapped tail) were previously in default_spaces — removed and refused.
DEFINED_RISK_STRATEGIES = ("iron_condor", "iron_butterfly")
UNDEFINED_RISK_STRATEGIES = ("short_strangle", "jade_lizard", "ratio_spread",
                             "short_straddle", "short_put", "short_call")


def _is_mock_source(data_source) -> bool:
    return str(getattr(data_source, "value", data_source)).strip().lower() in (
        "mock", "synthetic", "simulated", "random")


class StrategyOptimizer:
    """
    High-level strategy optimizer using genetic algorithm.

    adjust108 safety contract: defined-risk only, no silent mock data,
    fitness after full costs + slippage with drawdown / worst-trade /
    credit-to-max-loss penalties.
    """

    def __init__(
        self,
        symbol: str = "NIFTY",
        start_date: date = None,
        end_date: date = None,
        capital: float = 10_00_000,
        data_source: str = None,
        allow_mock: bool = False,
        max_drawdown_pct: float = 15.0,
        min_credit_to_max_loss: float = 0.10,
        slippage_bps: float = None,
    ):
        if data_source is None:
            raise ValueError(
                "data_source is required (adjust108: no silent mock default). "
                "Pass a real source, or data_source='mock', allow_mock=True "
                "for an explicitly-labelled synthetic run.")
        if _is_mock_source(data_source) and not allow_mock:
            raise ValueError(
                "Mock/synthetic data refused (adjust108). Pass allow_mock=True "
                "to run an explicitly-labelled synthetic optimization; its "
                "results must never be quoted as historical validation.")
        if capital <= 0:
            raise ValueError("capital must be positive")
        self.symbol = symbol
        self.start_date = start_date or date(2023, 1, 1)
        self.end_date = end_date or date(2024, 12, 31)
        if self.end_date <= self.start_date:
            raise ValueError("end_date must be after start_date")
        self.capital = capital
        self.data_source = data_source
        self.allow_mock = allow_mock
        self.is_mock = _is_mock_source(data_source)
        self.max_drawdown_pct = max_drawdown_pct
        self.min_credit_to_max_loss = min_credit_to_max_loss
        self.slippage_bps = slippage_bps

        # Defined-risk parameter spaces only (adjust108).
        self.default_spaces = {
            "iron_condor": {
                "short_delta": ParameterSpace("short_delta", 0.15, 0.40),
                "long_delta": ParameterSpace("long_delta", 0.05, 0.25),
                "profit_target_pct": ParameterSpace("profit_target_pct", 0.30, 0.70),
                "stop_loss_pct": ParameterSpace("stop_loss_pct", 0.50, 2.0),
                "vix_max_threshold": ParameterSpace("vix_max_threshold", 20, 40, param_type=int),
            },
            "iron_butterfly": {
                "wing_width": ParameterSpace("wing_width", 50, 300, param_type=int),
                "profit_target_pct": ParameterSpace("profit_target_pct", 0.30, 0.70),
                "stop_loss_pct": ParameterSpace("stop_loss_pct", 0.50, 2.0),
            },
        }

    def _check_strategy(self, strategy_name: str):
        if strategy_name in UNDEFINED_RISK_STRATEGIES:
            raise ValueError(
                f"{strategy_name} is undefined/uncapped risk — refused "
                f"(adjust108 defined-risk only: {', '.join(DEFINED_RISK_STRATEGIES)}).")
        if strategy_name not in self.default_spaces:
            raise ValueError(f"Unknown strategy: {strategy_name}")

    @staticmethod
    def _params_valid(strategy_name: str, params: Dict) -> bool:
        # Iron condor wings must sit outside the shorts: long delta < short
        # delta, otherwise the "hedge" is inside the short (inverted).
        if strategy_name == "iron_condor":
            return 0 < params.get("long_delta", 0.16) < params.get("short_delta", 0.30) < 0.5
        if strategy_name == "iron_butterfly":
            return params.get("wing_width", 200) >= 50
        return True

    def _fitness_from_result(self, result, metric: str, min_trades: int) -> Dict:
        """Fitness AFTER costs/slippage, with DD / worst / credit penalties.

        Pure function of the backtest result so it is unit-testable without
        running a backtest. Rejection is -inf with a named reason, never a
        quietly scaled-down score.
        """
        def g(name, default=None):
            v = getattr(result, name, default)
            return default if v is None else v
        total_trades = g("total_trades", 0)
        metrics = {
            "sharpe": g("sharpe_ratio", 0.0), "sortino": g("sortino_ratio", 0.0),
            "calmar": g("calmar_ratio", 0.0), "cagr": g("cagr", 0.0),
            "return": g("total_return_pct", 0.0),
            "profit_factor": g("profit_factor", 0.0),
            "max_drawdown_pct": g("max_drawdown_pct", 0.0),
            "win_rate": g("win_rate", 0.0), "total_trades": total_trades,
            "worst_trade": g("worst_trade", None),
            "avg_credit": g("avg_credit", None),
            "max_loss_per_trade": g("max_loss_per_trade", None),
            "total_costs": g("total_costs", None),
            "total_slippage": g("total_slippage", None),
            "data_source": str(self.data_source), "is_mock": self.is_mock,
            "costs_included": True, "slippage_included": True,
        }
        if total_trades < min_trades:
            return {"fitness": -np.inf, "reject_reason": f"only {total_trades} trades < {min_trades}", **metrics}
        if metrics["max_drawdown_pct"] > self.max_drawdown_pct:
            return {"fitness": -np.inf,
                    "reject_reason": f"max drawdown {metrics['max_drawdown_pct']:.1f}% > cap {self.max_drawdown_pct:.1f}%",
                    **metrics}
        # Credit must be a sane fraction of defined max loss, when reported.
        credit, max_loss = metrics["avg_credit"], metrics["max_loss_per_trade"]
        if credit is not None and max_loss:
            ratio = abs(credit) / abs(max_loss)
            metrics["credit_to_max_loss"] = ratio
            if ratio < self.min_credit_to_max_loss:
                return {"fitness": -np.inf,
                        "reject_reason": f"credit/max-loss {ratio:.3f} < floor {self.min_credit_to_max_loss:.3f}",
                        **metrics}
        fitness = float(metrics.get(metric, -np.inf))
        if not np.isfinite(fitness):
            return {"fitness": -np.inf, "reject_reason": f"metric {metric} not finite", **metrics}
        # Penalize drawdown and worst-trade severity continuously, so a
        # high-Sharpe-but-deep-DD candidate cannot win on Sharpe alone.
        fitness -= 0.05 * metrics["max_drawdown_pct"]
        if metrics["worst_trade"] is not None and self.capital > 0:
            fitness -= 2.0 * abs(min(0.0, metrics["worst_trade"])) / self.capital
        metrics["fitness"] = fitness
        return metrics

    def create_fitness_function(
        self,
        strategy_name: str,
        metric: str = "sharpe",
        min_trades: int = 10,
        start_date: date = None,
        end_date: date = None,
    ) -> Callable[[Dict], float]:
        """Create fitness function; costs + slippage are forced ON."""
        self._check_strategy(strategy_name)
        run_start = start_date or self.start_date
        run_end = end_date or self.end_date

        def fitness_fn(params: Dict) -> float:
            if not self._params_valid(strategy_name, params):
                return {"fitness": -np.inf, "reject_reason": "invalid params (wing inside short / bad width)"}
            try:
                # Explicit source — never the old hardcoded "mock".
                SETTINGS.data.source = self.data_source
                SETTINGS.data.start_date = run_start.isoformat()
                SETTINGS.data.end_date = run_end.isoformat()
                SETTINGS.backtest.initial_capital = self.capital
                # adjust108: fitness is meaningless gross of costs.
                SETTINGS.backtest.include_costs = True
                SETTINGS.backtest.include_slippage = True
                if self.slippage_bps is not None:
                    SETTINGS.costs.slippage_bps = self.slippage_bps

                if strategy_name == "iron_condor":
                    SETTINGS.strategy.strategy_type = "iron_condor"
                    SETTINGS.strategy.short_delta = params.get("short_delta", 0.30)
                    SETTINGS.strategy.long_delta = params.get("long_delta", 0.16)
                    SETTINGS.strategy.profit_target_pct = params.get("profit_target_pct", 0.50)
                    SETTINGS.strategy.stop_loss_pct = params.get("stop_loss_pct", 1.00)
                    SETTINGS.strategy.vix_max_threshold = params.get("vix_max_threshold", 35)
                elif strategy_name == "iron_butterfly":
                    SETTINGS.strategy.strategy_type = "iron_butterfly"
                    SETTINGS.strategy.profit_target_pct = params.get("profit_target_pct", 0.50)
                    SETTINGS.strategy.stop_loss_pct = params.get("stop_loss_pct", 1.00)

                dm = create_data_manager(SETTINGS.data)
                ge = create_greeks_engine()
                rd = create_regime_detector()
                sm = create_strategy_manager(ge, rd, SETTINGS.strategy)
                ps = create_position_sizer()
                engine = create_backtest_engine(
                    data_manager=dm, config=SETTINGS.backtest,
                    strategy_config=SETTINGS.strategy)
                engine.greeks_engine = ge
                engine.regime_detector = rd
                engine.strategy_manager = sm
                engine.position_sizer = ps
                result = engine.run_backtest(self.symbol, run_start, run_end)
                return self._fitness_from_result(result, metric, min_trades)
            except Exception as e:
                logger.error(f"Fitness evaluation error: {e}")
                return {"fitness": -np.inf, "reject_reason": f"evaluation error: {e}"}

        return fitness_fn

    def optimize(
        self,
        strategy_name: str,
        metric: str = "sharpe",
        population_size: int = 30,
        max_generations: int = 50,
        n_jobs: int = 1,
        seed: int = None,
    ) -> OptimizationResult:
        """Optimize strategy parameters (defined-risk only)."""
        self._check_strategy(strategy_name)
        if seed is not None:
            random.seed(seed); np.random.seed(seed)
        optimizer = GeneticOptimizer(
            param_spaces=self.default_spaces[strategy_name],
            fitness_fn=self.create_fitness_function(strategy_name, metric),
            population_size=population_size,
            max_generations=max_generations,
            n_jobs=n_jobs,
        )
        result = optimizer.optimize()
        result.config.update({
            "strategy": strategy_name, "metric": metric,
            "data_source": str(self.data_source), "is_mock": self.is_mock,
            "costs_included": True, "slippage_included": True,
            "max_drawdown_pct_cap": self.max_drawdown_pct,
            "min_credit_to_max_loss": self.min_credit_to_max_loss,
            "defined_risk_only": True,
        })
        if self.is_mock:
            logger.warning("MOCK optimization — synthetic data, NOT historical validation")
        return result

    def walk_forward_optimize(
        self,
        strategy_name: str,
        train_window: int = 252,
        test_window: int = 63,
        metric: str = "sharpe",
        **ga_kwargs
    ) -> List[Dict]:
        """Walk-forward: optimize on train window, evaluate best on the
        following unseen test window, roll forward. Returns one dict per
        fold with train/test fitness and the chosen params. Raises if the
        date range cannot fit even one fold (never a silent stub)."""
        self._check_strategy(strategy_name)
        from datetime import timedelta
        folds, cursor = [], self.start_date
        while True:
            train_end = cursor + timedelta(days=train_window)
            test_end = train_end + timedelta(days=test_window)
            if test_end > self.end_date:
                break
            train_fn = self.create_fitness_function(
                strategy_name, metric, start_date=cursor, end_date=train_end)
            optimizer = GeneticOptimizer(
                param_spaces=self.default_spaces[strategy_name],
                fitness_fn=train_fn,
                population_size=ga_kwargs.get("population_size", 20),
                max_generations=ga_kwargs.get("max_generations", 10),
                n_jobs=ga_kwargs.get("n_jobs", 1))
            best = optimizer.optimize().best_individual
            test_fn = self.create_fitness_function(
                strategy_name, metric, start_date=train_end, end_date=test_end)
            test_metrics = test_fn(best.genes)
            if not isinstance(test_metrics, dict):
                test_metrics = {"fitness": float(test_metrics)}
            folds.append({
                "train_start": cursor.isoformat(), "train_end": train_end.isoformat(),
                "test_start": train_end.isoformat(), "test_end": test_end.isoformat(),
                "params": dict(best.genes), "train_fitness": best.fitness,
                "test_fitness": test_metrics.get("fitness", -np.inf),
                "test_metrics": test_metrics,
                "data_source": str(self.data_source), "is_mock": self.is_mock,
            })
            cursor = train_end  # roll by train window; test stays unseen per fold
        if not folds:
            raise ValueError(
                f"Date range {self.start_date}..{self.end_date} too short for "
                f"train {train_window}d + test {test_window}d walk-forward fold")
        return folds


# Predefined optimization configs
OPTIMIZATION_CONFIGS = {
    "quick_test": {
        "population_size": 20,
        "max_generations": 10,
        "n_jobs": 2
    },
    "standard": {
        "population_size": 50,
        "max_generations": 50,
        "n_jobs": 4
    },
    "thorough": {
        "population_size": 100,
        "max_generations": 100,
        "n_jobs": 8
    }
}


def create_strategy_optimizer(
    symbol: str = "NIFTY",
    start_date: date = None,
    end_date: date = None,
    capital: float = 10_00_000,
    data_source: str = None,
    allow_mock: bool = False,
) -> StrategyOptimizer:
    """Factory function (adjust108: no silent mock default)."""
    return StrategyOptimizer(symbol, start_date, end_date, capital,
                             data_source, allow_mock=allow_mock)