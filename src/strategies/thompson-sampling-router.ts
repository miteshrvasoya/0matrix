import { BaseRoutingStrategy } from "../core/base-strategy.js";
import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";
import { clamp } from "../utils/math.js";
import { betaSample, SeededRng, stableSeed } from "../utils/rng.js";

interface RoutePosterior {
  successes: number;
  failures: number;
  observations: number;
  avgLatency: number;
}

export interface ThompsonSamplingRouterConfig {
  latencyPenaltyWeight?: number;
  maxLatencyMs?: number;
  confidenceTrials?: number;
  seed?: number;
}

export class ThompsonSamplingRouter extends BaseRoutingStrategy {
  private readonly latencyPenaltyWeight: number;
  private readonly maxLatencyMs: number;
  private readonly confidenceTrials: number;
  private readonly seed: number;
  private readonly rng: SeededRng;
  private state = new Map<string, RoutePosterior>();

  constructor(config: ThompsonSamplingRouterConfig = {}) {
    super();

    const latencyPenaltyWeight = config.latencyPenaltyWeight ?? 0.1;
    const maxLatencyMs = config.maxLatencyMs ?? 2000;
    const confidenceTrials = config.confidenceTrials ?? 300;
    const seed = config.seed ?? 42;

    if (latencyPenaltyWeight < 0) {
      throw new Error("latencyPenaltyWeight must be >= 0");
    }
    if (maxLatencyMs <= 0) {
      throw new Error("maxLatencyMs must be > 0");
    }
    if (confidenceTrials <= 0) {
      throw new Error("confidenceTrials must be > 0");
    }

    this.latencyPenaltyWeight = latencyPenaltyWeight;
    this.maxLatencyMs = maxLatencyMs;
    this.confidenceTrials = confidenceTrials;
    this.seed = seed;
    this.rng = new SeededRng(seed);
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

    for (const route of available) {
      const [alpha, beta] = this.posteriorParameters(route.name, metricMap);
      const sampledSuccess = betaSample(alpha, beta, this.rng);
      const latencyPenalty =
        this.latencyPenaltyWeight * this.normalizedLatency(route.name, metricMap);
      scored.push([route.name, sampledSuccess - latencyPenalty]);
    }

    scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const selectedRoute = scored[0]![0];
    const selectedScore = scored[0]![1];
    const confidence = this.estimateConfidence(
      selectedRoute,
      available.map((route) => route.name),
      metricMap,
    );

    return {
      selected_route: selectedRoute,
      score: Number(selectedScore.toFixed(6)),
      confidence: Number(confidence.toFixed(6)),
    };
  }

  recordOutcome(routeName: string, success: boolean, latencyMs: number, _cost?: number | null): void {
    const state = this.state.get(routeName) ?? {
      successes: 0,
      failures: 0,
      observations: 0,
      avgLatency: 1000,
    };
    state.observations += 1;
    if (success) {
      state.successes += 1;
    } else {
      state.failures += 1;
    }
    state.avgLatency += (latencyMs - state.avgLatency) / state.observations;
    this.state.set(routeName, state);
  }

  snapshotState(): Record<string, unknown> {
    const state: Record<string, RoutePosterior> = {};
    for (const [routeName, value] of this.state.entries()) {
      state[routeName] = { ...value };
    }
    return {
      latencyPenaltyWeight: this.latencyPenaltyWeight,
      maxLatencyMs: this.maxLatencyMs,
      seed: this.seed,
      state,
    };
  }

  restoreState(payload: Record<string, unknown>): void {
    this.state = new Map();
    const rawState = (payload.state as Record<string, Partial<RoutePosterior>> | undefined) ?? {};
    for (const [routeName, raw] of Object.entries(rawState)) {
      this.state.set(routeName, {
        successes: Number(raw.successes ?? 0),
        failures: Number(raw.failures ?? 0),
        observations: Number(raw.observations ?? 0),
        avgLatency: Number(raw.avgLatency ?? 1000),
      });
    }
  }

  private posteriorParameters(
    routeName: string,
    metrics: Readonly<Record<string, RouteMetrics>>,
  ): [number, number] {
    let metricSuccesses = 0;
    let metricFailures = 0;
    const metric = metrics[routeName];
    if (metric && metric.sample_size > 0) {
      metricSuccesses = Math.max(
        0,
        Math.min(metric.sample_size, Math.round(metric.success_rate * metric.sample_size)),
      );
      metricFailures = Math.max(0, metric.sample_size - metricSuccesses);
    }

    const state = this.state.get(routeName) ?? {
      successes: 0,
      failures: 0,
      observations: 0,
      avgLatency: 1000,
    };
    const alpha = metricSuccesses + state.successes + 1;
    const beta = metricFailures + state.failures + 1;
    return [alpha, beta];
  }

  private normalizedLatency(routeName: string, metrics: Readonly<Record<string, RouteMetrics>>): number {
    const metric = metrics[routeName];
    if (metric) {
      return clamp(metric.avg_latency / this.maxLatencyMs);
    }
    const state = this.state.get(routeName);
    if (!state) {
      return 0.5;
    }
    return clamp(state.avgLatency / this.maxLatencyMs);
  }

  private estimateConfidence(
    selectedRoute: string,
    routeNames: string[],
    metrics: Readonly<Record<string, RouteMetrics>>,
  ): number {
    const payload = [
      String(this.seed),
      routeNames.join(","),
      [...this.state.keys()]
        .sort()
        .map(
          (name) => {
            const state = this.state.get(name)!;
            return `${name}:${state.successes}:${state.failures}:${state.observations}:${state.avgLatency.toFixed(6)}`;
          },
        )
        .join(","),
      [...Object.keys(metrics)]
        .sort()
        .map((name) => {
          const metric = metrics[name]!;
          return `${name}:${metric.success_rate.toFixed(6)}:${metric.error_rate.toFixed(6)}:${metric.avg_latency.toFixed(6)}:${metric.sample_size}`;
        })
        .join(","),
    ].join("|");

    const simulatedRng = new SeededRng(stableSeed(payload));
    let wins = 0;
    for (let i = 0; i < this.confidenceTrials; i += 1) {
      if (this.sampleOnce(routeNames, metrics, simulatedRng) === selectedRoute) {
        wins += 1;
      }
    }
    return wins / this.confidenceTrials;
  }

  private sampleOnce(
    routeNames: string[],
    metrics: Readonly<Record<string, RouteMetrics>>,
    rng: SeededRng,
  ): string {
    let bestRoute = routeNames[0]!;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const routeName of routeNames) {
      const [alpha, beta] = this.posteriorParameters(routeName, metrics);
      const sampledSuccess = betaSample(alpha, beta, rng);
      const latencyPenalty =
        this.latencyPenaltyWeight * this.normalizedLatency(routeName, metrics);
      const score = sampledSuccess - latencyPenalty;
      if (score > bestScore || (score === bestScore && routeName < bestRoute)) {
        bestScore = score;
        bestRoute = routeName;
      }
    }
    return bestRoute;
  }
}
