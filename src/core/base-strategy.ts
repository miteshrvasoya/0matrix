import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import type { RoutingDecision } from "../models/routing-decision.js";

export abstract class BaseRoutingStrategy {
  abstract chooseRoute(
    context: PaymentContext,
    routes: RouteDefinition[],
    metrics: Readonly<Record<string, RouteMetrics>> | null,
  ): RoutingDecision;

  abstract recordOutcome(
    routeName: string,
    success: boolean,
    latencyMs: number,
    cost?: number | null,
  ): void;

  abstract snapshotState(): Record<string, unknown>;

  abstract restoreState(state: Record<string, unknown>): void;
}
