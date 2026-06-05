import { describe, expect, it } from "vitest";
import type { PaymentContext } from "../src/models/payment-context.js";
import type { RouteDefinition } from "../src/models/route-definition.js";
import type { RouteMetrics } from "../src/models/route-metrics.js";
import { EpsilonBanditRouter } from "../src/strategies/epsilon-bandit-router.js";
import { ThompsonSamplingRouter } from "../src/strategies/thompson-sampling-router.js";
import { WeightedRouter } from "../src/strategies/weighted-router.js";

describe("routing strategies", () => {
  const context: PaymentContext = {
    amount: 250,
    payment_method: "card",
    payer_bank: null,
    region: "EU",
    timestamp: "2026-03-07T00:00:00Z",
  };

  const routes: RouteDefinition[] = [
    { name: "route_a", cost: 0.3, capacity: 1000 },
    { name: "route_b", cost: 0.12, capacity: 1000 },
    { name: "route_c", cost: 0.25, capacity: 1000 },
  ];

  const metrics: Record<string, RouteMetrics> = {
    route_a: { success_rate: 0.95, error_rate: 0.05, avg_latency: 190, sample_size: 1000 },
    route_b: { success_rate: 0.93, error_rate: 0.07, avg_latency: 90, sample_size: 1000 },
    route_c: { success_rate: 0.9, error_rate: 0.1, avg_latency: 240, sample_size: 1000 },
  };

  it("weighted router selects expected route", () => {
    const router = new WeightedRouter();
    const decision = router.chooseRoute(context, routes, metrics);
    expect(decision.selected_route).toBe("route_b");
    expect(decision.score).toBeGreaterThan(0);
    expect(decision.confidence).toBeGreaterThanOrEqual(0);
  });

  it("weighted router tie-breaks by name", () => {
    const router = new WeightedRouter({
      successWeight: 1,
      latencyWeight: 0,
      costWeight: 0,
      errorWeight: 0,
    });
    const tiedMetrics = {
      route_a: { success_rate: 0.9, error_rate: 0.1, avg_latency: 100, sample_size: 10 },
      route_b: { success_rate: 0.9, error_rate: 0.1, avg_latency: 100, sample_size: 10 },
    };
    const decision = router.chooseRoute(context, routes.slice(0, 2), tiedMetrics);
    expect(decision.selected_route).toBe("route_a");
  });

  it("weighted router rejects no capacity", () => {
    const router = new WeightedRouter();
    const disabled = [{ name: "disabled", cost: 0.2, capacity: 0 }];
    expect(() => router.chooseRoute(context, disabled, metrics)).toThrow(
      "no routes with positive capacity",
    );
  });

  it("epsilon bandit cold start", () => {
    const router = new EpsilonBanditRouter({ epsilon: 0.1, seed: 11 });
    const decision = router.chooseRoute(context, routes, metrics);
    expect(decision.selected_route).toBe("route_a");
    expect(decision.confidence).toBeGreaterThanOrEqual(0);
  });

  it("epsilon bandit exploits after feedback", () => {
    const router = new EpsilonBanditRouter({ epsilon: 0, seed: 7 });
    router.recordOutcome("route_a", false, 1600);
    router.recordOutcome("route_a", false, 1400);
    router.recordOutcome("route_b", true, 120);
    router.recordOutcome("route_b", true, 110);
    const decision = router.chooseRoute(context, routes.slice(0, 2), metrics);
    expect(decision.selected_route).toBe("route_b");
  });

  it("thompson posterior updates", () => {
    const router = new ThompsonSamplingRouter({ seed: 9 });
    router.recordOutcome("route_a", true, 120);
    router.recordOutcome("route_a", false, 200);
    const state = router.snapshotState();
    const routeState = (state.state as Record<string, Record<string, number>>).route_a!;
    expect(routeState.observations).toBe(2);
    expect(routeState.successes).toBe(1);
    expect(routeState.failures).toBe(1);
  });

  it("thompson uses metric counts", () => {
    const router = new ThompsonSamplingRouter({ seed: 5 });
    const decision = router.chooseRoute(context, routes, metrics);
    expect(decision.selected_route).toBe("route_a");
    expect(decision.confidence).toBeGreaterThanOrEqual(0);
  });

  it("missing metrics uses neutral defaults", () => {
    const router = new WeightedRouter();
    const decision = router.chooseRoute(context, routes, {});
    expect(["route_a", "route_b", "route_c"]).toContain(decision.selected_route);
  });
});
