import { describe, expect, it } from "vitest";
import type { PaymentContext } from "../src/models/payment-context.js";
import type { RouteDefinition } from "../src/models/route-definition.js";
import type { RouteMetrics } from "../src/models/route-metrics.js";
import { ContextualBanditRouter } from "../src/strategies/contextual-bandit-router.js";
import { PredictiveFailureRouter } from "../src/strategies/predictive-failure-router.js";
import { ThompsonSamplingRouter } from "../src/strategies/thompson-sampling-router.js";

describe("advanced routing strategies", () => {
  const routes: RouteDefinition[] = [
    { name: "route_a", cost: 0.22, capacity: 1000 },
    { name: "route_b", cost: 0.22, capacity: 1000 },
    { name: "route_c", cost: 0.18, capacity: 1000 },
  ];

  const contextA: PaymentContext = {
    amount: 640,
    payment_method: "card",
    payer_bank: "BankA",
    region: "US",
    timestamp: "2026-03-16T09:30:00Z",
  };

  const contextB: PaymentContext = {
    amount: 80,
    payment_method: "wallet",
    payer_bank: "BankB",
    region: "US",
    timestamp: "2026-03-16T20:15:00Z",
  };

  const metrics: Record<string, RouteMetrics> = {
    route_a: { success_rate: 0.98, error_rate: 0.02, avg_latency: 180, sample_size: 2500 },
    route_b: { success_rate: 0.92, error_rate: 0.08, avg_latency: 70, sample_size: 2500 },
    route_c: { success_rate: 0.9, error_rate: 0.1, avg_latency: 110, sample_size: 2500 },
  };

  it("thompson sampling selects high probability route", () => {
    const router = new ThompsonSamplingRouter({ seed: 17 });
    const decision = router.chooseRoute(contextA, routes.slice(0, 2), metrics);
    expect(decision.selected_route).toBe("route_a");
    expect(decision.confidence).toBeGreaterThanOrEqual(0);
  });

  it("contextual bandit changes with payment context", () => {
    const router = new ContextualBanditRouter({
      routePreferences: {
        route_a: ["BankA"],
        route_b: ["BankB"],
      },
      bankAffinityBonus: 0.18,
    });
    const tiedMetrics = {
      route_a: { success_rate: 0.95, error_rate: 0.05, avg_latency: 120, sample_size: 1200 },
      route_b: { success_rate: 0.95, error_rate: 0.05, avg_latency: 120, sample_size: 1200 },
    };

    const decisionA = router.chooseRoute(contextA, routes.slice(0, 2), tiedMetrics);
    const decisionB = router.chooseRoute(contextB, routes.slice(0, 2), tiedMetrics);

    expect(decisionA.selected_route).toBe("route_a");
    expect(decisionB.selected_route).toBe("route_b");
  });

  it("predictive failure router avoids degrading route", () => {
    const router = new PredictiveFailureRouter({ historyWindow: 8 });
    const initialDecision = router.chooseRoute(contextA, routes.slice(0, 2), metrics);
    expect(initialDecision.selected_route).toBe("route_a");

    for (const latencyMs of [180, 210, 260, 340]) {
      router.recordOutcome("route_a", false, latencyMs);
    }
    for (const latencyMs of [95, 100, 105, 110]) {
      router.recordOutcome("route_b", true, latencyMs);
    }

    const degradedDecision = router.chooseRoute(contextA, routes.slice(0, 2), metrics);
    expect(degradedDecision.selected_route).toBe("route_b");
  });

  it("metric changes shift contextual reward", () => {
    const router = new ContextualBanditRouter({
      routePreferences: {
        route_a: ["BankA"],
        route_b: ["BankB"],
      },
      bankAffinityBonus: 0.05,
    });
    const healthyMetrics = {
      route_a: { success_rate: 0.97, error_rate: 0.03, avg_latency: 90, sample_size: 900 },
      route_b: { success_rate: 0.92, error_rate: 0.08, avg_latency: 120, sample_size: 900 },
    };
    const degradedMetrics = {
      route_a: { success_rate: 0.82, error_rate: 0.18, avg_latency: 190, sample_size: 900 },
      route_b: { success_rate: 0.96, error_rate: 0.04, avg_latency: 95, sample_size: 900 },
    };

    const decisionHealthy = router.chooseRoute(contextA, routes.slice(0, 2), healthyMetrics);
    const decisionDegraded = router.chooseRoute(contextA, routes.slice(0, 2), degradedMetrics);

    expect(decisionHealthy.selected_route).toBe("route_a");
    expect(decisionDegraded.selected_route).toBe("route_b");
  });

  it("advanced strategies behave differently", () => {
    const thompson = new ThompsonSamplingRouter({ seed: 17 });
    const contextual = new ContextualBanditRouter({
      routePreferences: { route_b: ["BankB"] },
      bankAffinityBonus: 0.2,
    });
    const predictive = new PredictiveFailureRouter({ historyWindow: 8 });

    for (const latencyMs of [170, 220, 280, 360]) {
      predictive.recordOutcome("route_a", false, latencyMs);
    }

    const thompsonDecision = thompson.chooseRoute(contextB, routes.slice(0, 2), metrics);
    const contextualDecision = contextual.chooseRoute(contextB, routes.slice(0, 2), metrics);
    const predictiveDecision = predictive.chooseRoute(contextB, routes.slice(0, 2), metrics);

    const selectedRoutes = new Set([
      thompsonDecision.selected_route,
      contextualDecision.selected_route,
      predictiveDecision.selected_route,
    ]);
    expect(selectedRoutes.size).toBeGreaterThanOrEqual(2);
  });
});
