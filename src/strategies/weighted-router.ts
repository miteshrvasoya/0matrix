import { BaseRoutingStrategy } from "../core/base-strategy.js";
import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";
import { clamp } from "../utils/math.js";

interface FeedbackStats {
  observations: number;
  successes: number;
  avgLatency: number;
}

export interface WeightedRouterConfig {
  successWeight?: number;
  latencyWeight?: number;
  costWeight?: number;
  errorWeight?: number;
  maxLatencyMs?: number;
  maxCost?: number;
}

export class WeightedRouter extends BaseRoutingStrategy {
  private readonly successWeight: number;
  private readonly latencyWeight: number;
  private readonly costWeight: number;
  private readonly errorWeight: number;
  private readonly maxLatencyMs: number;
  private readonly maxCost: number;
  private feedback = new Map<string, FeedbackStats>();

  constructor(config: WeightedRouterConfig = {}) {
    super();

    const successWeight = config.successWeight ?? 0.4;
    const latencyWeight = config.latencyWeight ?? 0.25;
    const costWeight = config.costWeight ?? 0.2;
    const errorWeight = config.errorWeight ?? 0.15;
    const maxLatencyMs = config.maxLatencyMs ?? 2000;
    const maxCost = config.maxCost ?? 5;

    if (maxLatencyMs <= 0) {
      throw new Error("maxLatencyMs must be > 0");
    }
    if (maxCost <= 0) {
      throw new Error("maxCost must be > 0");
    }

    const total = successWeight + latencyWeight + costWeight + errorWeight;
    if (total <= 0) {
      throw new Error("at least one weight must be > 0");
    }

    this.successWeight = successWeight / total;
    this.latencyWeight = latencyWeight / total;
    this.costWeight = costWeight / total;
    this.errorWeight = errorWeight / total;
    this.maxLatencyMs = maxLatencyMs;
    this.maxCost = maxCost;
  }

  chooseRoute(
    _context: PaymentContext,
    routes: RouteDefinition[],
    metrics: Readonly<Record<string, RouteMetrics>> | null,
  ): RoutingDecision {
    const available = routes
      .filter((route) => route.capacity > 0)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (available.length === 0) {
      throw new Error("no routes with positive capacity");
    }

    const metricMap = metrics ?? {};
    const scored = available.map((route) => {
      const routeMetrics = this.resolveMetrics(route.name, metricMap);
      return [route, this.score(route, routeMetrics)] as const;
    });

    scored.sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name));
    const bestRoute = scored[0]![0];
    const bestScore = scored[0]![1];
    const confidence = this.weightedConfidence(scored);

    return {
      selected_route: bestRoute.name,
      score: Number(bestScore.toFixed(6)),
      confidence: Number(confidence.toFixed(6)),
    };
  }

  recordOutcome(routeName: string, success: boolean, latencyMs: number, _cost?: number | null): void {
    const stats = this.feedback.get(routeName) ?? {
      observations: 0,
      successes: 0,
      avgLatency: 1000,
    };
    stats.observations += 1;
    if (success) {
      stats.successes += 1;
    }
    stats.avgLatency += (latencyMs - stats.avgLatency) / stats.observations;
    this.feedback.set(routeName, stats);
  }

  snapshotState(): Record<string, unknown> {
    const feedback: Record<string, FeedbackStats> = {};
    for (const [route, stats] of this.feedback.entries()) {
      feedback[route] = { ...stats };
    }
    return { feedback };
  }

  restoreState(state: Record<string, unknown>): void {
    const feedback = (state.feedback as Record<string, Partial<FeedbackStats>> | undefined) ?? {};
    this.feedback = new Map();
    for (const [routeName, raw] of Object.entries(feedback)) {
      this.feedback.set(routeName, {
        observations: Number(raw.observations ?? 0),
        successes: Number(raw.successes ?? 0),
        avgLatency: Number(raw.avgLatency ?? 1000),
      });
    }
  }

  private resolveMetrics(routeName: string, metrics: Readonly<Record<string, RouteMetrics>>): RouteMetrics {
    const metric = metrics[routeName];
    if (metric) {
      return metric;
    }

    const observed = this.feedback.get(routeName);
    if (observed && observed.observations > 0) {
      const successRate = observed.successes / observed.observations;
      return {
        success_rate: successRate,
        error_rate: 1 - successRate,
        avg_latency: observed.avgLatency,
        sample_size: observed.observations,
      };
    }

    return { success_rate: 0.5, error_rate: 0.5, avg_latency: 1000, sample_size: 0 };
  }

  private score(route: RouteDefinition, routeMetrics: RouteMetrics): number {
    const success = clamp(routeMetrics.success_rate);
    const errorInverse = 1 - clamp(routeMetrics.error_rate);
    const latencyInverse = 1 - clamp(routeMetrics.avg_latency / this.maxLatencyMs);
    const costInverse = 1 - clamp(route.cost / this.maxCost);

    return (
      this.successWeight * success +
      this.latencyWeight * latencyInverse +
      this.costWeight * costInverse +
      this.errorWeight * errorInverse
    );
  }

  private weightedConfidence(scored: ReadonlyArray<readonly [RouteDefinition, number]>): number {
    if (scored.length === 1) {
      return 1;
    }
    const margin = scored[0]![1] - scored[1]![1];
    return clamp(margin);
  }
}
