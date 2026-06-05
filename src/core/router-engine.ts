import "../strategies/index.js";
import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";
import { BaseRoutingStrategy } from "./base-strategy.js";
import { StrategyRegistry } from "./strategy-registry.js";

export class RouterEngine {
  private readonly strategy: BaseRoutingStrategy;

  constructor(
    strategy: BaseRoutingStrategy | string,
    config: Record<string, unknown> | null = null,
  ) {
    this.strategy = RouterEngine.resolveStrategy(strategy, config);
  }

  static fromRegistry(strategyName: string, config: Record<string, unknown> | null = null): RouterEngine {
    return new RouterEngine(strategyName, config);
  }

  route(
    context: PaymentContext,
    routes: RouteDefinition[],
    metrics: Readonly<Record<string, RouteMetrics>> | null = null,
  ): RoutingDecision {
    if (routes.length === 0) {
      throw new Error("routes must not be empty");
    }

    const decision = this.strategy.chooseRoute(context, routes, metrics ?? {});
    if (decision.confidence < 0 || decision.confidence > 1) {
      throw new Error("strategy returned invalid confidence outside [0, 1]");
    }
    return decision;
  }

  recordOutcome(
    routeName: string,
    success: boolean,
    latencyMs: number,
    cost: number | null = null,
  ): void {
    this.strategy.recordOutcome(routeName, success, latencyMs, cost);
  }

  snapshotState(): Record<string, unknown> {
    return this.strategy.snapshotState();
  }

  restoreState(state: Record<string, unknown>): void {
    this.strategy.restoreState(state);
  }

  private static resolveStrategy(
    strategy: BaseRoutingStrategy | string,
    config: Record<string, unknown> | null,
  ): BaseRoutingStrategy {
    if (strategy instanceof BaseRoutingStrategy) {
      return strategy;
    }
    if (typeof strategy === "string") {
      return StrategyRegistry.create(strategy, config ?? {});
    }
    throw new TypeError("strategy must be a BaseRoutingStrategy instance or registered name");
  }
}
