import type { BaseRoutingStrategy } from "../core/base-strategy.js";
import { RouterEngine } from "../core/router-engine.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import { mean } from "../utils/math.js";
import type { TrafficSimulator } from "./traffic-simulator.js";

export interface StrategyBenchmarkResult {
  strategyName: string;
  transactions: number;
  successRate: number;
  avgLatencyMs: number;
  avgCost: number;
  costImpactVsCheapest: number;
}

export class StrategyBenchmarkRunner {
  private readonly routes: RouteDefinition[];
  private readonly baselineMetrics: Record<string, RouteMetrics>;
  private readonly simulator: TrafficSimulator;

  constructor(
    routes: RouteDefinition[],
    baselineMetrics: Readonly<Record<string, RouteMetrics>>,
    simulator: TrafficSimulator,
  ) {
    if (routes.length === 0) {
      throw new Error("routes must not be empty");
    }
    this.routes = routes;
    this.baselineMetrics = cloneMetrics(baselineMetrics);
    this.simulator = simulator;
  }

  run(
    strategies: Readonly<Record<string, BaseRoutingStrategy>>,
    transactions = 5000,
  ): StrategyBenchmarkResult[] {
    if (transactions <= 0) {
      throw new Error("transactions must be > 0");
    }

    const contexts = this.simulator.generateBatch(transactions);
    const cheapestCost = Math.min(...this.routes.map((route) => route.cost));
    const results: StrategyBenchmarkResult[] = [];

    for (const [strategyName, strategy] of Object.entries(strategies)) {
      const engine = new RouterEngine(strategy);
      const dynamicMetrics = cloneMetrics(this.baselineMetrics);
      const routeByName = Object.fromEntries(this.routes.map((route) => [route.name, route]));

      let successes = 0;
      const latencies: number[] = [];
      const costs: number[] = [];

      for (const context of contexts) {
        const decision = engine.route(context, this.routes, dynamicMetrics);
        const selectedRoute = routeByName[decision.selected_route];
        if (!selectedRoute) {
          throw new Error(`unknown route selected: ${decision.selected_route}`);
        }

        const outcome = this.simulator.simulateOutcome(selectedRoute);
        if (outcome.success) {
          successes += 1;
        }
        latencies.push(outcome.latencyMs);
        costs.push(outcome.cost);

        engine.recordOutcome(selectedRoute.name, outcome.success, outcome.latencyMs, outcome.cost);
        dynamicMetrics[selectedRoute.name] = updateMetrics(
          dynamicMetrics[selectedRoute.name],
          outcome.success,
          outcome.latencyMs,
        );
      }

      const avgCost = costs.length > 0 ? mean(costs) : 0;
      results.push({
        strategyName,
        transactions,
        successRate: successes / transactions,
        avgLatencyMs: latencies.length > 0 ? mean(latencies) : 0,
        avgCost,
        costImpactVsCheapest: cheapestCost > 0 ? avgCost / cheapestCost : 0,
      });
    }

    return results.sort((a, b) => b.successRate - a.successRate);
  }
}

function cloneMetrics(metrics: Readonly<Record<string, RouteMetrics>>): Record<string, RouteMetrics> {
  return Object.fromEntries(
    Object.entries(metrics).map(([name, value]) => [
      name,
      {
        success_rate: value.success_rate,
        error_rate: value.error_rate,
        avg_latency: value.avg_latency,
        sample_size: value.sample_size,
      },
    ]),
  );
}

function updateMetrics(
  current: RouteMetrics | undefined,
  success: boolean,
  latencyMs: number,
): RouteMetrics {
  const base = current ?? {
    success_rate: 0.5,
    error_rate: 0.5,
    avg_latency: 1000,
    sample_size: 0,
  };

  const nextSample = base.sample_size + 1;
  const priorSuccesses = base.success_rate * base.sample_size;
  const successes = priorSuccesses + (success ? 1 : 0);
  const nextSuccessRate = successes / nextSample;

  return {
    success_rate: nextSuccessRate,
    error_rate: 1 - nextSuccessRate,
    avg_latency: base.avg_latency + (latencyMs - base.avg_latency) / nextSample,
    sample_size: nextSample,
  };
}
