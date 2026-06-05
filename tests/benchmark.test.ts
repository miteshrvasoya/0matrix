import { describe, expect, it } from "vitest";
import { buildReport } from "../src/benchmark/performance-report.js";
import { StrategyBenchmarkRunner } from "../src/benchmark/strategy-benchmark.js";
import { TrafficSimulator } from "../src/benchmark/traffic-simulator.js";
import { ContextualBanditRouter } from "../src/strategies/contextual-bandit-router.js";
import { EpsilonBanditRouter } from "../src/strategies/epsilon-bandit-router.js";
import { PredictiveFailureRouter } from "../src/strategies/predictive-failure-router.js";
import { ThompsonSamplingRouter } from "../src/strategies/thompson-sampling-router.js";
import { WeightedRouter } from "../src/strategies/weighted-router.js";

describe("benchmark runner", () => {
  it("produces report", () => {
    const routes = [
      { name: "route_a", cost: 0.25, capacity: 1000 },
      { name: "route_b", cost: 0.18, capacity: 1000 },
    ];
    const baseline = {
      route_a: { success_rate: 0.95, error_rate: 0.05, avg_latency: 160, sample_size: 500 },
      route_b: { success_rate: 0.92, error_rate: 0.08, avg_latency: 90, sample_size: 500 },
    };
    const simulator = new TrafficSimulator({ routeTruth: baseline, seed: 7 });
    const runner = new StrategyBenchmarkRunner(routes, baseline, simulator);

    const results = runner.run(
      {
        weighted: new WeightedRouter(),
        bandit: new EpsilonBanditRouter({ seed: 7 }),
        thompson: new ThompsonSamplingRouter({ seed: 7 }),
        contextual_bandit: new ContextualBanditRouter(),
        predictive_failure: new PredictiveFailureRouter(),
      },
      200,
    );

    const report = buildReport(results);
    const payload = report.toDict();

    expect(results).toHaveLength(5);
    expect(payload.runs).toHaveLength(5);
    expect(payload.runs.every((row) => "strategy" in row)).toBe(true);
  });
});
