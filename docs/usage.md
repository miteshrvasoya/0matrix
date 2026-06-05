# Usage Guide

This guide focuses on the day-to-day use of `smart-routing-algorithms`: creating engines, preparing inputs, selecting routes, feeding back outcomes, persisting strategy state, and extending the framework.

## 1. Basic Usage Pattern

Every decision uses the same pattern:

1. create or load a strategy
2. build `PaymentContext`
3. build `RouteDefinition` candidates
4. provide `RouteMetrics`
5. call `engine.route(...)`
6. execute the payment in the host system
7. call `engine.recordOutcome(...)`

## 2. Create an Engine

### Load by Strategy Name

```typescript
import { RouterEngine } from "smart-routing-algorithms";

const engine = new RouterEngine("weighted");
```

This is usually the best option when the active strategy comes from configuration.

### Load by Strategy Instance

```typescript
import { ContextualBanditRouter, RouterEngine } from "smart-routing-algorithms";

const engine = new RouterEngine(
  new ContextualBanditRouter({
    routePreferences: {
      route_a: ["BankA"],
      route_b: ["BankB"],
    },
    bankAffinityBonus: 0.1,
  }),
);
```

This is useful when you want direct constructor control in code.

## 3. Build the Inputs

### Payment Context

```typescript
const context = {
  amount: 249.99,
  payment_method: "card",
  payer_bank: "BankA",
  region: "US",
  timestamp: "2026-03-16T09:30:00Z",
};
```

Guidance:

- `amount`: numeric transaction amount used by context-sensitive strategies
- `payment_method`: such as `card`, `wallet`, `bank_transfer`
- `payer_bank`: optional issuer/bank hint used by contextual strategies
- `region`: host-defined routing region or geography label
- `timestamp`: used by time-aware strategies such as `ContextualBanditRouter`

### Route Definitions

```typescript
const routes = [
  { name: "route_a", cost: 0.32, capacity: 1000 },
  { name: "route_b", cost: 0.18, capacity: 1000 },
];
```

Guidance:

- `name` must match the keys used in the metrics dictionary
- `cost` should be expressed in the same units across all routes
- `capacity <= 0` means the route will be ignored by built-in strategies

### Route Metrics

```typescript
const metrics = {
  route_a: { success_rate: 0.97, error_rate: 0.03, avg_latency: 180, sample_size: 2400 },
  route_b: { success_rate: 0.93, error_rate: 0.07, avg_latency: 95, sample_size: 2500 },
};
```

Guidance:

- `success_rate` and `error_rate` should be normalized values in `[0, 1]`
- `avg_latency` should be a consistent time unit, typically milliseconds
- `sample_size` represents how much evidence the metrics are based on

## 4. Make a Routing Decision

```typescript
const decision = engine.route(context, routes, metrics);

console.log(decision.selected_route);
console.log(decision.score);
console.log(decision.confidence);
```

Interpretation:

- `selected_route`: route name to execute
- `score`: strategy-specific ranking value, only directly comparable within the same strategy
- `confidence`: normalized confidence estimate, not a guaranteed probability of success

## 5. Feed Back Real Outcomes

After the host executes the payment, feed the real outcome back into the engine.

```typescript
engine.recordOutcome(decision.selected_route, true, 112, 0.18);
```

Why this matters:

- adaptive strategies learn from actual outcomes
- predictive strategies use recent latency and failure behavior
- snapshots become more useful over time

If you skip `recordOutcome(...)`, deterministic strategies still work, but adaptive strategies will not improve.

## 6. Persist and Restore State

The framework never decides where state lives. Persist it in your own storage layer.

```typescript
const snapshot = engine.snapshotState();

// host persists snapshot
// await db.save({ strategyName: "thompson", state: snapshot });

engine.restoreState(snapshot);
```

Recommended persistence events:

- on graceful shutdown
- periodically on a timer
- after every N outcomes
- before strategy migrations or deploys

## 7. Switch Strategies Without Changing the Host Contract

```typescript
let engine = new RouterEngine("weighted");
// later
engine = new RouterEngine("thompson");
// later
engine = new RouterEngine("predictive_failure");
```

The host still provides the same inputs and consumes the same `RoutingDecision` output.

## 8. Common Usage Patterns

### Pattern A: Configuration-Driven Strategy Selection

```typescript
const strategyName = "contextual_bandit";
const strategyConfig = {
  bankAffinityBonus: 0.12,
  routePreferences: {
    route_a: ["BankA"],
    route_b: ["BankB"],
  },
};

const engine = new RouterEngine(strategyName, strategyConfig);
```

### Pattern B: Per-Merchant or Per-Region Engines

You can keep separate engines if merchants or regions should not share learning state.

Examples:

- one engine per merchant
- one engine per country
- one engine per payment method

### Pattern C: Warm Start After Restart

```typescript
const engine = new RouterEngine("thompson");
engine.restoreState(savedSnapshot);
```

## 9. Register a Custom Strategy

```typescript
import {
  BaseRoutingStrategy,
  RouterEngine,
  StrategyRegistry,
  type PaymentContext,
  type RouteDefinition,
  type RouteMetrics,
  type RoutingDecision,
} from "smart-routing-algorithms";

class LowestCostRouter extends BaseRoutingStrategy {
  chooseRoute(
    _context: PaymentContext,
    routes: RouteDefinition[],
    _metrics: Readonly<Record<string, RouteMetrics>> | null,
  ): RoutingDecision {
    const route = routes
      .filter((item) => item.capacity > 0)
      .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name))[0]!;
    return { selected_route: route.name, score: -route.cost, confidence: 1 };
  }

  recordOutcome(): void {}

  snapshotState(): Record<string, unknown> {
    return {};
  }

  restoreState(): void {}
}

StrategyRegistry.register("lowest_cost", () => new LowestCostRouter(), { overwrite: true });
const engine = new RouterEngine("lowest_cost");
```

## 10. Choose the Right Strategy

Start with these defaults:

- `WeightedRouter`: best baseline and easiest production rollout
- `EpsilonBanditRouter`: good first adaptive strategy
- `ThompsonSamplingRouter`: better when route evidence quality differs a lot
- `ContextualBanditRouter`: use when route performance changes by payment context
- `PredictiveFailureRouter`: use when route degradation happens before hard failure

For the detailed comparison, see [algorithms.md](algorithms.md).

## 11. Usage in Go

An optional Go SDK wrapper is available under `sdk/go/`. The framework shape is the same:

- create engine
- provide context, routes, metrics
- call `Route`
- feed `RecordOutcome`

```go
engine, _ := smartrouter.NewRouterEngine(smartrouter.NewWeightedRouter(nil))
decision, _ := engine.Route(ctx, routes, metrics)
engine.RecordOutcome(decision.SelectedRoute, true, 110.0, smartrouter.Float64Ptr(0.18))
```

## 12. Common Mistakes to Avoid

- Passing route names in `metrics` that do not exist in `routes`
- Mixing latency units across routes
- Forgetting to call `recordOutcome(...)` for adaptive strategies
- Treating `confidence` as a guaranteed success probability
- Sharing the same strategy state across tenants that should be isolated

## 13. Next Reading

- [integration.md](integration.md) for production integration patterns
- [algorithms.md](algorithms.md) for strategy internals and tradeoffs
- [benchmarking.md](benchmarking.md) for offline evaluation
