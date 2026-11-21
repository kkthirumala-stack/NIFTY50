"""
Strategy Optimizer with Genetic Algorithm
Optimizes strategy parameters using evolutionary algorithms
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
        # Parallel evaluation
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


class StrategyOptimizer:
    """
    High-level strategy optimizer using genetic algorithm
    """
    
    def __init__(
        self,
        symbol: str = "NIFTY",
        start_date: date = None,
        end_date: date = None,
        capital: float = 10_00_000,
        data_source: str = "mock"
    ):
        self.symbol = symbol
        self.start_date = start_date or date(2023, 1, 1)
        self.end_date = end_date or date(2024, 12, 31)
        self.capital = capital
        self.data_source = data_source
        
        # Default parameter spaces for common strategies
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
            "short_strangle": {
                "call_delta": ParameterSpace("call_delta", 0.10, 0.30),
                "put_delta": ParameterSpace("put_delta", 0.10, 0.30),
                "profit_target_pct": ParameterSpace("profit_target_pct", 0.30, 0.70),
                "stop_loss_pct": ParameterSpace("stop_loss_pct", 0.50, 3.0),
            },
            "jade_lizard": {
                "put_delta": ParameterSpace("put_delta", 0.20, 0.40),
                "call_delta": ParameterSpace("call_delta", 0.05, 0.20),
                "profit_target_pct": ParameterSpace("profit_target_pct", 0.30, 0.60),
            },
            "ratio_spread": {
                "ratio": ParameterSpace("ratio", 1, 3, param_type=int, choices=[1, 2]),
                "profit_target_pct": ParameterSpace("profit_target_pct", 0.30, 0.60),
                "stop_loss_pct": ParameterSpace("stop_loss_pct", 0.50, 2.0),
            },
        }
    
    def create_fitness_function(
        self,
        strategy_name: str,
        metric: str = "sharpe",
        min_trades: int = 10
    ) -> Callable[[Dict], float]:
        """Create fitness function for a strategy"""
        
        def fitness_fn(params: Dict) -> float:
            try:
                # Setup backtest with params
                SETTINGS.data.source = "mock"
                SETTINGS.data.start_date = self.start_date.isoformat()
                SETTINGS.data.end_date = self.end_date.isoformat()
                SETTINGS.backtest.initial_capital = self.capital
                
                # Apply strategy-specific params
                if strategy_name == "iron_condor":
                    SETTINGS.strategy.strategy_type = "iron_condor"
                    SETTINGS.strategy.short_delta = params.get("short_delta", 0.30)
                    SETTINGS.strategy.long_delta = params.get("long_delta", 0.16)
                    SETTINGS.strategy.profit_target_pct = params.get("profit_target_pct", 0.50)
                    SETTINGS.strategy.stop_loss_pct = params.get("stop_loss_pct", 1.00)
                    SETTINGS.strategy.vix_max_threshold = params.get("vix_max_threshold", 35)
                
                # Create and run backtest
                dm = create_data_manager(SETTINGS.data)
                ge = create_greeks_engine()
                rd = create_regime_detector()
                sm = create_strategy_manager(ge, rd, SETTINGS.strategy)
                ps = create_position_sizer()
                
                engine = create_backtest_engine(
                    data_manager=dm,
                    config=SETTINGS.backtest,
                    strategy_config=SETTINGS.strategy
                )
                engine.greeks_engine = ge
                engine.regime_detector = rd
                engine.strategy_manager = sm
                engine.position_sizer = ps
                
                result = engine.run_backtest(self.symbol, self.start_date, self.end_date)
                
                # Penalize insufficient trades
                if result.total_trades < min_trades:
                    return -1000.0
                
                # Return metric
                metrics = {
                    "sharpe": result.sharpe_ratio,
                    "sortino": result.sortino_ratio,
                    "calmar": result.calmar_ratio,
                    "cagr": result.cagr,
                    "return": result.total_return_pct,
                    "profit_factor": result.profit_factor,
                    "max_drawdown": result.max_drawdown_pct,
                    "win_rate": result.win_rate,
                    "total_trades": result.total_trades
                }
                
                fitness = metrics.get(metric, -np.inf)
                
                # Penalize excessive drawdown
                if result.max_drawdown_pct > 20:
                    fitness *= 0.5
                
                return {"fitness": fitness, **metrics}
                
            except Exception as e:
                logger.error(f"Fitness evaluation error: {e}")
                return -np.inf
        
        return fitness_fn
    
    def optimize(
        self,
        strategy_name: str,
        metric: str = "sharpe",
        population_size: int = 30,
        max_generations: int = 50,
        n_jobs: int = 4
    ) -> OptimizationResult:
        """Optimize strategy parameters"""
        
        if strategy_name not in self.default_spaces:
            raise ValueError(f"Unknown strategy: {strategy_name}")
        
        param_spaces = self.default_spaces[strategy_name]
        fitness_fn = self.create_fitness_function(strategy_name, metric)
        
        optimizer = GeneticOptimizer(
            param_spaces=param_spaces,
            fitness_fn=fitness_fn,
            population_size=population_size,
            max_generations=max_generations,
            n_jobs=n_jobs
        )
        
        return optimizer.optimize()
    
    def walk_forward_optimize(
        self,
        strategy_name: str,
        train_window: int = 252,
        test_window: int = 63,
        metric: str = "sharpe",
        **ga_kwargs
    ) -> List[Dict]:
        """Walk-forward optimization"""
        # Similar to backtest engine's WalkForwardOptimizer but with GA
        pass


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
    data_source: str = "mock"
) -> StrategyOptimizer:
    """Factory function"""
    return StrategyOptimizer(symbol, start_date, end_date, capital, data_source)