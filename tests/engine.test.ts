import { describe, expect, it } from "vitest";
import { BaseRoutingStrategy } from "../src/core/base-strategy.js";
import { RouterEngine } from "../src/core/router-engine.js";
import type { PaymentContext } from "../src/models/payment-context.js";
import type { RouteDefinition } from "../src/models/route-definition.js";
import type { RouteMetrics } from "../src/models/route-metrics.js";
import type { RoutingDecision } from "../src/models/routing-decision.js";
import "../src/strategies/index.js";

class EchoStrategy extends BaseRoutingStrategy {
  lastRecord: [string, boolean, number, number | null | undefined] | null = null;

  chooseRoute(
    _context: PaymentContext,
    routes: RouteDefinition[],
    _metrics: Readonly<Record<string, RouteMetrics>> | null,
  ): RoutingDecision {
    return { selected_route: routes[0]!.name, score: 0.55, confidence: 0.88 };
  }

  recordOutcome(routeName: string, success: boolean, latencyMs: number, cost?: number | null): void {
    this.lastRecord = [routeName, success, latencyMs, cost];
  }

  snapshotState(): Record<string, unknown> {
    return { lastRecord: this.lastRecord };
  }

  restoreState(state: Record<string, unknown>): void {
    this.lastRecord = (state.lastRecord as typeof this.lastRecord) ?? null;
  }
}

class BadStrategy extends BaseRoutingStrategy {
  chooseRoute(): RoutingDecision {
    return { selected_route: "bad", score: 0.1, confidence: 1.2 };
  }

  recordOutcome(): void {}

  snapshotState(): Record<string, unknown> {
    return {};
  }

  restoreState(): void {}
}

describe("RouterEngine", () => {
  const context: PaymentContext = {
    amount: 100,
    payment_method: "card",
    payer_bank: "BankA",
    region: "US",
    timestamp: "2026-03-07T00:00:00Z",
  };

  const routes: RouteDefinition[] = [
    { name: "route_a", cost: 0.1, capacity: 10 },
    { name: "route_b", cost: 0.2, capacity: 10 },
  ];

  const metrics: Record<string, RouteMetrics> = {
    route_a: { success_rate: 0.8, error_rate: 0.2, avg_latency: 100, sample_size: 10 },
    route_b: { success_rate: 0.9, error_rate: 0.1, avg_latency: 90, sample_size: 10 },
  };

  it("delegates route decision", () => {
    const engine = new RouterEngine(new EchoStrategy());
    const decision = engine.route(context, routes, metrics);
    expect(decision.selected_route).toBe("route_a");
    expect(decision.confidence).toBeCloseTo(0.88);
  });

  it("roundtrips outcome feedback", () => {
    const strategy = new EchoStrategy();
    const engine = new RouterEngine(strategy);
    engine.recordOutcome("route_a", true, 87.2, 0.21);
    expect(strategy.lastRecord).toEqual(["route_a", true, 87.2, 0.21]);
  });

  it("rejects invalid confidence", () => {
    const engine = new RouterEngine(new BadStrategy());
    expect(() => engine.route(context, routes, metrics)).toThrow(
      "strategy returned invalid confidence outside [0, 1]",
    );
  });

  it("accepts registered strategy name", () => {
    const engine = new RouterEngine("thompson");
    const decision = engine.route(context, routes, metrics);
    expect(["route_a", "route_b"]).toContain(decision.selected_route);
    expect(decision.confidence).toBeGreaterThanOrEqual(0);
  });

  it("loads from registry", () => {
    const engine = RouterEngine.fromRegistry("weighted");
    const decision = engine.route(context, routes, metrics);
    expect(["route_a", "route_b"]).toContain(decision.selected_route);
    expect(decision.confidence).toBeGreaterThanOrEqual(0);
  });
});
