import { StrategyRegistry } from "../core/strategy-registry.js";
import { ContextualBanditRouter } from "./contextual-bandit-router.js";
import { EpsilonBanditRouter } from "./epsilon-bandit-router.js";
import { PredictiveFailureRouter } from "./predictive-failure-router.js";
import { ThompsonSamplingRouter } from "./thompson-sampling-router.js";
import { WeightedRouter } from "./weighted-router.js";

StrategyRegistry.register("weighted", (config) => new WeightedRouter(config), { overwrite: true });
StrategyRegistry.register("bandit", (config) => new EpsilonBanditRouter(config), { overwrite: true });
StrategyRegistry.register("epsilon_bandit", (config) => new EpsilonBanditRouter(config), { overwrite: true });
StrategyRegistry.register("thompson", (config) => new ThompsonSamplingRouter(config), { overwrite: true });
StrategyRegistry.register("contextual_bandit", (config) => new ContextualBanditRouter(config), {
  overwrite: true,
});
StrategyRegistry.register("predictive_failure", (config) => new PredictiveFailureRouter(config), {
  overwrite: true,
});

export {
  ContextualBanditRouter,
  EpsilonBanditRouter,
  PredictiveFailureRouter,
  ThompsonSamplingRouter,
  WeightedRouter,
};
