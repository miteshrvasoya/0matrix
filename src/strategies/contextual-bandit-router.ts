import { BaseRoutingStrategy } from "../core/base-strategy.js";
import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";
import { FixedDeque } from "../utils/deque.js";
import { clamp } from "../utils/math.js";

interface ContextFeatures {
  payerBank: string;
  paymentMethod: string;
  amountBand: string;
  timeOfDay: string;
}

interface RewardStats {
  observations: number;
  averageReward: number;
}

export interface ContextualBanditRouterConfig {
  successRateWeight?: number;
  latencyWeight?: number;
  costWeight?: number;
  bankAffinityBonus?: number;
  learnedRewardWeight?: number;
  maxLatencyMs?: number;
  maxCost?: number;
  routePreferences?: Record<string, string | string[]>;
}

export class ContextualBanditRouter extends BaseRoutingStrategy {
  private readonly successRateWeight: number;
  private readonly latencyWeight: number;
  private readonly costWeight: number;
  private readonly bankAffinityBonus: number;
  private readonly learnedRewardWeight: number;
  private readonly maxLatencyMs: number;
  private readonly maxCost: number;
  private readonly routePreferences: Map<string, Set<string>>;
  private routeContextStats = new Map<string, Map<string, RewardStats>>();
  private routeStats = new Map<string, RewardStats>();
  private pendingContexts = new Map<string, FixedDeque<string>>();

  constructor(config: ContextualBanditRouterConfig = {}) {
    super();

    const successRateWeight = config.successRateWeight ?? 0.55;
    const latencyWeight = config.latencyWeight ?? 0.25;
    const costWeight = config.costWeight ?? 0.2;
    const bankAffinityBonus = config.bankAffinityBonus ?? 0.08;
    const learnedRewardWeight = config.learnedRewardWeight ?? 0.35;
    const maxLatencyMs = config.maxLatencyMs ?? 2000;
    const maxCost = config.maxCost ?? 5;

    if (maxLatencyMs <= 0) {
      throw new Error("maxLatencyMs must be > 0");
    }
    if (maxCost <= 0) {
      throw new Error("maxCost must be > 0");
    }
    if (bankAffinityBonus < 0) {
      throw new Error("bankAffinityBonus must be >= 0");
    }
    if (learnedRewardWeight < 0 || learnedRewardWeight > 1) {
      throw new Error("learnedRewardWeight must be in [0, 1]");
    }

    const totalWeight = successRateWeight + latencyWeight + costWeight;
    if (totalWeight <= 0) {
      throw new Error("at least one weight must be > 0");
    }

    this.successRateWeight = successRateWeight / totalWeight;
    this.latencyWeight = latencyWeight / totalWeight;
    this.costWeight = costWeight / totalWeight;
    this.bankAffinityBonus = bankAffinityBonus;
    this.learnedRewardWeight = learnedRewardWeight;
    this.maxLatencyMs = maxLatencyMs;
    this.maxCost = maxCost;
    this.routePreferences = normalizePreferences(config.routePreferences ?? {});
  }

  chooseRoute(
    context: PaymentContext,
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
    const featureKey = this.featureKey(context);
    const scored: Array<[string, number]> = [];

    for (const route of available) {
      const score = this.predictReward(context, route, metricMap);
      scored.push([route.name, score]);
    }

    scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const selectedRoute = scored[0]![0];
    const selectedScore = scored[0]![1];

    const queue = this.pendingContexts.get(selectedRoute) ?? new FixedDeque<string>(1000);
    queue.append(featureKey);
    this.pendingContexts.set(selectedRoute, queue);

    return {
      selected_route: selectedRoute,
      score: Number(selectedScore.toFixed(6)),
      confidence: Number(confidenceFromMargin(scored).toFixed(6)),
    };
  }

  predictReward(
    context: PaymentContext,
    route: RouteDefinition,
    metrics: Readonly<Record<string, RouteMetrics>>,
  ): number {
    const features = this.extractFeatures(context);
    const weights = this.resolveContextWeights(features);
    const routeMetrics = this.resolveMetrics(route.name, metrics);
    const successComponent = clamp(routeMetrics.success_rate);
    const latencyPenalty = clamp(routeMetrics.avg_latency / this.maxLatencyMs);
    const costPenalty = clamp(route.cost / this.maxCost);

    const baseReward =
      weights.success * successComponent -
      weights.latency * latencyPenalty -
      weights.cost * costPenalty;

    const learnedReward = this.learnedReward(route.name, this.featureKey(context), baseReward);
    const affinityBonus = this.hasBankAffinity(route.name, features) ? this.bankAffinityBonus : 0;

    return (1 - this.learnedRewardWeight) * baseReward + this.learnedRewardWeight * learnedReward + affinityBonus;
  }

  recordOutcome(routeName: string, success: boolean, latencyMs: number, cost?: number | null): void {
    const contextQueue = this.pendingContexts.get(routeName) ?? new FixedDeque<string>(1000);
    const featureKey = contextQueue.popleft() ?? "__default__";
    this.pendingContexts.set(routeName, contextQueue);

    const observedReward = this.observedReward(success, latencyMs, cost ?? 0);

    const routeStat = this.routeStats.get(routeName) ?? { observations: 0, averageReward: 0 };
    this.updateStats(routeStat, observedReward);
    this.routeStats.set(routeName, routeStat);

    const routeContexts = this.routeContextStats.get(routeName) ?? new Map<string, RewardStats>();
    const contextStats = routeContexts.get(featureKey) ?? { observations: 0, averageReward: 0 };
    this.updateStats(contextStats, observedReward);
    routeContexts.set(featureKey, contextStats);
    this.routeContextStats.set(routeName, routeContexts);
  }

  snapshotState(): Record<string, unknown> {
    const routeStats: Record<string, RewardStats> = {};
    for (const [routeName, stats] of this.routeStats.entries()) {
      routeStats[routeName] = { ...stats };
    }

    const routeContextStats: Record<string, Record<string, RewardStats>> = {};
    for (const [routeName, contextStats] of this.routeContextStats.entries()) {
      routeContextStats[routeName] = {};
      for (const [featureKey, stats] of contextStats.entries()) {
        routeContextStats[routeName]![featureKey] = { ...stats };
      }
    }

    return { routeStats, routeContextStats };
  }

  restoreState(state: Record<string, unknown>): void {
    this.routeStats = new Map();
    const rawRouteStats = (state.routeStats as Record<string, Partial<RewardStats>> | undefined) ?? {};
    for (const [routeName, raw] of Object.entries(rawRouteStats)) {
      this.routeStats.set(routeName, {
        observations: Number(raw.observations ?? 0),
        averageReward: Number(raw.averageReward ?? 0),
      });
    }

    this.routeContextStats = new Map();
    const rawContextStats =
      (state.routeContextStats as Record<string, Record<string, Partial<RewardStats>>> | undefined) ?? {};
    for (const [routeName, rawContexts] of Object.entries(rawContextStats)) {
      const contexts = new Map<string, RewardStats>();
      for (const [featureKey, raw] of Object.entries(rawContexts)) {
        contexts.set(featureKey, {
          observations: Number(raw.observations ?? 0),
          averageReward: Number(raw.averageReward ?? 0),
        });
      }
      this.routeContextStats.set(routeName, contexts);
    }
    this.pendingContexts = new Map();
  }

  private resolveMetrics(routeName: string, metrics: Readonly<Record<string, RouteMetrics>>): RouteMetrics {
    const metric = metrics[routeName];
    if (metric) {
      return metric;
    }

    const routeStat = this.routeStats.get(routeName);
    if (routeStat && routeStat.observations > 0) {
      const successRate = clamp(routeStat.averageReward + 0.5);
      return {
        success_rate: successRate,
        error_rate: 1 - successRate,
        avg_latency: 1000,
        sample_size: routeStat.observations,
      };
    }

    return { success_rate: 0.5, error_rate: 0.5, avg_latency: 1000, sample_size: 0 };
  }

  private learnedReward(routeName: string, featureKey: string, baseReward: number): number {
    const routeContexts = this.routeContextStats.get(routeName);
    const specific = routeContexts?.get(featureKey);
    if (specific && specific.observations > 0) {
      return specific.averageReward;
    }

    const overall = this.routeStats.get(routeName);
    if (overall && overall.observations > 0) {
      return overall.averageReward;
    }
    return baseReward;
  }

  private hasBankAffinity(routeName: string, features: ContextFeatures): boolean {
    if (!features.payerBank) {
      return false;
    }
    const preferredBanks = this.routePreferences.get(routeName);
    if (preferredBanks && preferredBanks.size > 0) {
      return preferredBanks.has(features.payerBank);
    }
    return routeName.toLowerCase().replace(/_/g, "").includes(features.payerBank.replace(/\s/g, ""));
  }

  private observedReward(success: boolean, latencyMs: number, cost: number): number {
    return (
      this.successRateWeight * (success ? 1 : 0) -
      this.latencyWeight * clamp(latencyMs / this.maxLatencyMs) -
      this.costWeight * clamp(cost / this.maxCost)
    );
  }

  private resolveContextWeights(features: ContextFeatures): { success: number; latency: number; cost: number } {
    let success = this.successRateWeight;
    let latency = this.latencyWeight;
    let cost = this.costWeight;

    if (features.amountBand === "high") {
      success += 0.1;
      cost = Math.max(0.01, cost - 0.05);
    } else if (features.amountBand === "low") {
      cost += 0.05;
    }

    if (features.paymentMethod === "wallet" || features.paymentMethod === "upi") {
      latency += 0.08;
    } else if (features.paymentMethod === "bank_transfer") {
      success += 0.05;
    }

    if (features.timeOfDay === "evening" || features.timeOfDay === "night") {
      latency += 0.05;
    }

    const total = success + latency + cost;
    return { success: success / total, latency: latency / total, cost: cost / total };
  }

  private extractFeatures(context: PaymentContext): ContextFeatures {
    return {
      payerBank: (context.payer_bank ?? "").trim().toLowerCase(),
      paymentMethod: context.payment_method.trim().toLowerCase(),
      amountBand: amountBand(context.amount),
      timeOfDay: timeOfDay(context.timestamp),
    };
  }

  private featureKey(context: PaymentContext): string {
    const features = this.extractFeatures(context);
    return [features.payerBank || "none", features.paymentMethod, features.amountBand, features.timeOfDay].join("|");
  }

  private updateStats(stats: RewardStats, reward: number): void {
    stats.observations += 1;
    stats.averageReward += (reward - stats.averageReward) / stats.observations;
  }
}

function amountBand(amount: number): string {
  if (amount < 100) {
    return "low";
  }
  if (amount < 500) {
    return "medium";
  }
  return "high";
}

function timeOfDay(timestamp: Date | string): string {
  const hour =
    timestamp instanceof Date
      ? timestamp.getUTCHours()
      : new Date(timestamp.replace("Z", "+00:00")).getUTCHours();

  if (hour >= 6 && hour < 12) {
    return "morning";
  }
  if (hour >= 12 && hour < 18) {
    return "afternoon";
  }
  if (hour >= 18 && hour < 23) {
    return "evening";
  }
  return "night";
}

function normalizePreferences(
  routePreferences: Record<string, string | string[]>,
): Map<string, Set<string>> {
  const normalized = new Map<string, Set<string>>();
  for (const [routeName, banks] of Object.entries(routePreferences)) {
    if (typeof banks === "string") {
      normalized.set(routeName, new Set([banks.trim().toLowerCase()]));
    } else {
      normalized.set(routeName, new Set(banks.map((bank) => bank.trim().toLowerCase())));
    }
  }
  return normalized;
}

function confidenceFromMargin(scored: ReadonlyArray<readonly [string, number]>): number {
  if (scored.length === 1) {
    return 1;
  }
  return clamp(scored[0]![1] - scored[1]![1]);
}
