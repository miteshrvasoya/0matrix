import { BaseRoutingStrategy } from "../core/base-strategy.js";
import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";
import { FixedDeque } from "../utils/deque.js";
import { clamp, mean, pvariance } from "../utils/math.js";

interface RouteHealthHistory {
  latencies: FixedDeque<number>;
  errors: FixedDeque<number>;
}

export interface PredictiveFailureRouterConfig {
  latencyTrendWeight?: number;
  errorTrendWeight?: number;
  instabilityWeight?: number;
  latencyPenaltyWeight?: number;
  maxLatencyMs?: number;
  historyWindow?: number;
}

export class PredictiveFailureRouter extends BaseRoutingStrategy {
  private readonly latencyTrendWeight: number;
  private readonly errorTrendWeight: number;
  private readonly instabilityWeight: number;
  private readonly latencyPenaltyWeight: number;
  private readonly maxLatencyMs: number;
  private readonly historyWindow: number;
  private history = new Map<string, RouteHealthHistory>();

  constructor(config: PredictiveFailureRouterConfig = {}) {
    super();

    const latencyTrendWeight = config.latencyTrendWeight ?? 0.4;
    const errorTrendWeight = config.errorTrendWeight ?? 0.35;
    const instabilityWeight = config.instabilityWeight ?? 0.25;
    const latencyPenaltyWeight = config.latencyPenaltyWeight ?? 0.15;
    const maxLatencyMs = config.maxLatencyMs ?? 2000;
    const historyWindow = config.historyWindow ?? 20;

    if (maxLatencyMs <= 0) {
      throw new Error("maxLatencyMs must be > 0");
    }
    if (historyWindow < 4) {
      throw new Error("historyWindow must be >= 4");
    }
    if (latencyPenaltyWeight < 0) {
      throw new Error("latencyPenaltyWeight must be >= 0");
    }

    const total = latencyTrendWeight + errorTrendWeight + instabilityWeight;
    if (total <= 0) {
      throw new Error("risk weights must total > 0");
    }

    this.latencyTrendWeight = latencyTrendWeight / total;
    this.errorTrendWeight = errorTrendWeight / total;
    this.instabilityWeight = instabilityWeight / total;
    this.latencyPenaltyWeight = latencyPenaltyWeight;
    this.maxLatencyMs = maxLatencyMs;
    this.historyWindow = historyWindow;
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
    const scored: Array<[string, number]> = [];
    const riskByRoute = new Map<string, number>();

    for (const route of available) {
      const routeMetrics = this.resolveMetrics(route.name, metricMap);
      const riskScore = this.calculateRisk(route.name, routeMetrics);
      const latencyPenalty =
        this.latencyPenaltyWeight * clamp(routeMetrics.avg_latency / this.maxLatencyMs);
      const score = clamp(routeMetrics.success_rate) - latencyPenalty - riskScore;
      scored.push([route.name, score]);
      riskByRoute.set(route.name, riskScore);
    }

    scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const selectedRoute = scored[0]![0];
    const selectedScore = scored[0]![1];
    const selectedRisk = riskByRoute.get(selectedRoute) ?? 0;

    return {
      selected_route: selectedRoute,
      score: Number(selectedScore.toFixed(6)),
      confidence: Number(confidenceFromMargin(scored, selectedRisk).toFixed(6)),
    };
  }

  calculateRisk(routeName: string, routeMetrics: RouteMetrics): number {
    const history = this.getHistory(routeName);
    const latencyGrowth = this.latencyGrowth(history, routeMetrics);
    const errorSpike = this.errorSpike(history, routeMetrics);
    const latencyVariance = this.latencyVariance(history);

    return clamp(
      this.latencyTrendWeight * latencyGrowth +
        this.errorTrendWeight * errorSpike +
        this.instabilityWeight * latencyVariance,
    );
  }

  recordOutcome(routeName: string, success: boolean, latencyMs: number, _cost?: number | null): void {
    const history = this.getHistory(routeName);
    history.latencies.append(latencyMs);
    history.errors.append(success ? 0 : 1);
  }

  snapshotState(): Record<string, unknown> {
    const history: Record<string, { latencies: number[]; errors: number[] }> = {};
    for (const [routeName, value] of this.history.entries()) {
      history[routeName] = {
        latencies: value.latencies.toArray(),
        errors: value.errors.toArray(),
      };
    }
    return { history };
  }

  restoreState(state: Record<string, unknown>): void {
    this.history = new Map();
    const rawHistory =
      (state.history as Record<string, { latencies?: number[]; errors?: number[] }> | undefined) ?? {};
    for (const [routeName, raw] of Object.entries(rawHistory)) {
      this.history.set(routeName, {
        latencies: FixedDeque.fromArray(raw.latencies ?? [], this.historyWindow),
        errors: FixedDeque.fromArray(raw.errors ?? [], this.historyWindow),
      });
    }
  }

  private getHistory(routeName: string): RouteHealthHistory {
    let history = this.history.get(routeName);
    if (!history) {
      history = {
        latencies: new FixedDeque<number>(this.historyWindow),
        errors: new FixedDeque<number>(this.historyWindow),
      };
      this.history.set(routeName, history);
    }
    return history;
  }

  private resolveMetrics(routeName: string, metrics: Readonly<Record<string, RouteMetrics>>): RouteMetrics {
    const metric = metrics[routeName];
    if (metric) {
      return metric;
    }

    const history = this.history.get(routeName);
    if (history && history.latencies.length > 0 && history.errors.length > 0) {
      const avgLatency = mean(history.latencies.toArray());
      const errorRate = mean(history.errors.toArray());
      return {
        success_rate: 1 - errorRate,
        error_rate: errorRate,
        avg_latency: avgLatency,
        sample_size: history.errors.length,
      };
    }

    return { success_rate: 0.5, error_rate: 0.5, avg_latency: 1000, sample_size: 0 };
  }

  private latencyGrowth(history: RouteHealthHistory, routeMetrics: RouteMetrics): number {
    const latencies = history.latencies.toArray();
    if (latencies.length >= 4) {
      const midpoint = Math.floor(latencies.length / 2);
      const earlier = latencies.slice(0, midpoint);
      const recent = latencies.slice(midpoint);
      const baseline = Math.max(mean(earlier), 1);
      return clamp(Math.max(0, mean(recent) - baseline) / baseline);
    }
    if (latencies.length > 0) {
      const baseline = Math.max(mean(latencies), 1);
      return clamp(Math.max(0, routeMetrics.avg_latency - baseline) / baseline);
    }
    return clamp(routeMetrics.avg_latency / 4000);
  }

  private errorSpike(history: RouteHealthHistory, routeMetrics: RouteMetrics): number {
    const errors = history.errors.toArray();
    if (errors.length >= 4) {
      const midpoint = Math.floor(errors.length / 2);
      const earlier = errors.slice(0, midpoint);
      const recent = errors.slice(midpoint);
      const baseline = mean(earlier);
      const recentRate = mean(recent);
      const spike = Math.max(0, recentRate - baseline);
      return clamp(Math.max(routeMetrics.error_rate, recentRate) + spike);
    }
    if (errors.length > 0) {
      return clamp(Math.max(routeMetrics.error_rate, mean(errors)));
    }
    return clamp(routeMetrics.error_rate);
  }

  private latencyVariance(history: RouteHealthHistory): number {
    const latencies = history.latencies.toArray();
    if (latencies.length < 2) {
      return 0;
    }
    const variance = pvariance(latencies);
    return clamp(Math.sqrt(variance) / this.maxLatencyMs);
  }
}

function confidenceFromMargin(scored: ReadonlyArray<readonly [string, number]>, selectedRisk: number): number {
  if (scored.length === 1) {
    return 1 - selectedRisk / 2;
  }
  const margin = clamp(scored[0]![1] - scored[1]![1]);
  const stability = 1 - selectedRisk / 2;
  return clamp((margin + stability) / 2);
}
