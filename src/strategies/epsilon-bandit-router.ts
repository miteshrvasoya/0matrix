import { BaseRoutingStrategy } from "../core/base-strategy.js";
import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";
import { clamp } from "../utils/math.js";
import { SeededRng, stableSeed } from "../utils/rng.js";

interface BanditState {
  attempts: number;
  estimatedReward: number;
}

export interface EpsilonBanditRouterConfig {
  epsilon?: number;
  successWeight?: number;
  latencyWeight?: number;
  maxLatencyMs?: number;
  confidenceTrials?: number;
  seed?: number;
}

export class EpsilonBanditRouter extends BaseRoutingStrategy {
  private readonly epsilon: number;
  private readonly successWeight: number;
  private readonly latencyWeight: number;
  private readonly maxLatencyMs: number;
  private readonly confidenceTrials: number;
  private readonly seed: number;
  private readonly rng: SeededRng;
  private state = new Map<string, BanditState>();

  constructor(config: EpsilonBanditRouterConfig = {}) {
    super();

    const epsilon = config.epsilon ?? 0.1;
    const successWeight = config.successWeight ?? 0.7;
    const latencyWeight = config.latencyWeight ?? 0.3;
    const maxLatencyMs = config.maxLatencyMs ?? 2000;
    const confidenceTrials = config.confidenceTrials ?? 300;
    const seed = config.seed ?? 42;

    if (epsilon < 0 || epsilon > 1) {
      throw new Error("epsilon must be in [0, 1]");
    }
    if (maxLatencyMs <= 0) {
      throw new Error("maxLatencyMs must be > 0");
    }
    if (confidenceTrials <= 0) {
      throw new Error("confidenceTrials must be > 0");
    }

    const total = successWeight + latencyWeight;
    if (total <= 0) {
      throw new Error("successWeight + latencyWeight must be > 0");
    }

    this.epsilon = epsilon;
    this.successWeight = successWeight / total;
    this.latencyWeight = latencyWeight / total;
    this.maxLatencyMs = maxLatencyMs;
    this.confidenceTrials = confidenceTrials;
    this.seed = seed;
    this.rng = new SeededRng(seed);
  }

  chooseRoute(
    _context: PaymentContext,
    routes: RouteDefinition[],
    _metrics: Readonly<Record<string, RouteMetrics>> | null,
  ): RoutingDecision {
    const eligible = routes
      .filter((route) => route.capacity > 0)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (eligible.length === 0) {
      throw new Error("no routes with positive capacity");
    }

    const eligibleNames = eligible.map((route) => route.name);
    this.ensureRoutes(eligibleNames);
    const selected = this.selectRoute(eligibleNames, this.rng);
    const score = this.state.get(selected)!.estimatedReward;
    const confidence = this.estimateConfidence(selected, eligibleNames);

    return {
      selected_route: selected,
      score: Number(score.toFixed(6)),
      confidence: Number(confidence.toFixed(6)),
    };
  }

  recordOutcome(routeName: string, success: boolean, latencyMs: number, _cost?: number | null): void {
    this.ensureRoutes([routeName]);
    const reward = this.reward(success, latencyMs);
    const state = this.state.get(routeName)!;
    state.attempts += 1;
    state.estimatedReward += (reward - state.estimatedReward) / state.attempts;
  }

  snapshotState(): Record<string, unknown> {
    const state: Record<string, BanditState> = {};
    for (const [route, data] of this.state.entries()) {
      state[route] = { ...data };
    }
    return {
      epsilon: this.epsilon,
      successWeight: this.successWeight,
      latencyWeight: this.latencyWeight,
      maxLatencyMs: this.maxLatencyMs,
      seed: this.seed,
      state,
    };
  }

  restoreState(payload: Record<string, unknown>): void {
    this.state = new Map();
    const rawState = (payload.state as Record<string, Partial<BanditState>> | undefined) ?? {};
    for (const [routeName, raw] of Object.entries(rawState)) {
      this.state.set(routeName, {
        attempts: Number(raw.attempts ?? 0),
        estimatedReward: Number(raw.estimatedReward ?? 0),
      });
    }
  }

  private reward(success: boolean, latencyMs: number): number {
    const successComponent = success ? 1 : 0;
    const latencyScore = 1 - clamp(latencyMs / this.maxLatencyMs);
    return this.successWeight * successComponent + this.latencyWeight * latencyScore;
  }

  private selectRoute(routeNames: string[], rng: SeededRng): string {
    const unseen = routeNames.filter((name) => this.state.get(name)!.attempts === 0);
    if (unseen.length > 0) {
      return unseen[0]!;
    }
    if (rng.next() < this.epsilon) {
      return rng.choice(routeNames);
    }

    let bestScore = Math.max(...routeNames.map((name) => this.state.get(name)!.estimatedReward));
    const bestRoutes = routeNames.filter((name) => this.state.get(name)!.estimatedReward === bestScore);
    return bestRoutes.sort()[0]!;
  }

  private estimateConfidence(selectedRoute: string, routeNames: string[]): number {
    const payload = [
      String(this.seed),
      routeNames.join(","),
      [...this.state.keys()]
        .sort()
        .map(
          (name) =>
            `${name}:${this.state.get(name)!.attempts}:${this.state.get(name)!.estimatedReward.toFixed(8)}`,
        )
        .join(","),
    ].join("|");

    const simulatedRng = new SeededRng(stableSeed(payload));
    let wins = 0;
    for (let i = 0; i < this.confidenceTrials; i += 1) {
      if (this.selectRoute(routeNames, simulatedRng) === selectedRoute) {
        wins += 1;
      }
    }
    return wins / this.confidenceTrials;
  }

  private ensureRoutes(routeNames: string[]): void {
    for (const routeName of routeNames) {
      if (!this.state.has(routeName)) {
        this.state.set(routeName, { attempts: 0, estimatedReward: 0 });
      }
    }
  }
}
