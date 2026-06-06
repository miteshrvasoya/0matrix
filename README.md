# smart-routing-algorithms

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/typescript-5.8%2B-blue.svg)](package.json)
[![Node](https://img.shields.io/badge/node-20%2B-green.svg)](package.json)
[![Go](https://img.shields.io/badge/go-1.21%2B-00ADD8.svg)](sdk/go/go.mod)

`smart-routing-algorithms` is an in-process routing decision framework for payment orchestration systems. It focuses only on route selection logic and learning strategies.

It does not:

- run a server
- execute payments
- store data
- expose HTTP or RPC APIs

Your host system keeps ownership of payment execution, persistence, metrics collection, merchant rules, and operational controls. This library accepts routing inputs, selects a route, and learns from post-execution feedback.

## Why This Exists

Payment orchestration stacks typically need to optimize across competing route qualities:

- success rate
- latency
- cost
- reliability

The routing logic for those goals often gets mixed into application services, schedulers, or API layers. This project separates that concern into a reusable strategy framework with a stable integration surface.

## How It Fits Into an Existing System

```mermaid
flowchart LR
    Host[Host payment system] -->|Build PaymentContext + routes + metrics| Engine[RouterEngine]
    Engine --> Strategy[Routing strategy]
    Strategy --> Decision[RoutingDecision]
    Decision --> Host
    Host -->|Execute payment on selected route| Processor[Gateway / processor]
    Host -->|Collect outcome + latency + cost| Metrics[Metrics / storage]
    Metrics -->|recordOutcome + snapshotState| Engine
```

Typical runtime flow:

1. The host builds a `PaymentContext` from the incoming payment request.
2. The host loads the currently available `RouteDefinition` objects.
3. The host loads a recent route metrics snapshot into `RouteMetrics`.
4. `RouterEngine` asks the active strategy to select the best route.
5. The host executes the payment using the chosen route.
6. The host feeds the actual result back through `recordOutcome(...)`.
7. The host optionally persists `snapshotState()` and restores it on restart.

## Using in Your Project

This library is an in-process dependency. You import it into your payment orchestration service, wire your existing route catalog and metrics into the typed inputs, and call `RouterEngine` at decision time. It never runs as a standalone service.

### Install

**TypeScript / Node.js (20+)**

```bash
npm install smart-routing-algorithms
# or, while developing against a local checkout:
npm install /path/to/smart-routing-algorithms
```

```typescript
import { RouterEngine } from "smart-routing-algorithms";
```

The package exposes ESM entry points from `dist/index.js` with TypeScript types in `dist/index.d.ts`. Build the library once if you install from source: `npm run build`.

**Go (1.21+)**

Copy or reference the module under `sdk/go/` in your repo, then add a `replace` directive or publish the module under your organization:

```bash
go get github.com/<your-org>/smart-routing-algorithms/sdk/go
```

```go
import smartrouter "github.com/<your-org>/smart-routing-algorithms/sdk/go"
```

The Go SDK mirrors the same engine API (`Route`, `RecordOutcome`, `SnapshotState`, `RestoreState`) and ships built-in strategies for `weighted`, `bandit`, `epsilon_bandit`, and `thompson`. TypeScript is the canonical implementation and includes the full strategy set (`contextual_bandit`, `predictive_failure`) plus benchmark tooling.

### Prerequisites

Your host system must already provide:

| Host capability | Used for |
|---|---|
| Payment execution (gateway, PSP, processor) | Acting on `RoutingDecision.selected_route` |
| Route catalog / configuration | Building eligible `RouteDefinition[]` per request |
| Route performance metrics | Populating `RouteMetrics` snapshots |
| Optional persistence | Storing and restoring `snapshotState()` |
| Fallback policy | Handling empty route lists, execution failures, or missing metrics |

The library selects a route. Your system executes the payment, aggregates metrics, and owns all storage.

### Detailed Runtime Flow

```mermaid
sequenceDiagram
    participant Client as Client / API caller
    participant Host as Your orchestration service
    participant Catalog as Route catalog
    participant Metrics as Metrics store
    participant Engine as RouterEngine
    participant Strategy as Active strategy
    participant PSP as Gateway / processor
    participant State as Your persistence

    Client->>Host: Payment request
    Host->>Catalog: Resolve eligible routes for request
    Catalog-->>Host: Route configs
    Host->>Metrics: Load recent route metrics
    Metrics-->>Host: Success, latency, error aggregates
    Host->>Host: Map to PaymentContext + RouteDefinition[] + RouteMetrics
    Host->>State: Load saved strategy snapshot (optional)
    Host->>Engine: restoreState(snapshot)
    Host->>Engine: route(context, routes, metrics)
    Engine->>Strategy: chooseRoute(...)
    Strategy-->>Engine: RoutingDecision
    Engine-->>Host: selected_route, score, confidence
    Host->>PSP: Execute payment on selected route
    PSP-->>Host: success/failure, latency, cost
    Host->>Engine: recordOutcome(route, success, latencyMs, cost)
    Engine->>Strategy: Update internal learning state
    Host->>Engine: snapshotState()
    Engine-->>Host: Serializable state blob
    Host->>State: Persist snapshot (optional)
    Host-->>Client: Payment result
```

**Step-by-step:**

1. **Receive a payment request** in your orchestration layer (API handler, worker, or saga step).
2. **Filter routes** using your own rules: merchant config, currency, region, maintenance flags, capacity limits, compliance rules. Only routes that pass host-side filters become candidates.
3. **Load metrics** from your observability layer (rolling windows, health tables, execution logs). Normalize them into `RouteMetrics` keyed by route `name`.
4. **Build `PaymentContext`** from the payment request fields the active strategy cares about (amount, method, bank, region, timestamp).
5. **Obtain or reuse a `RouterEngine` instance** configured with your chosen strategy. On process startup, restore any saved snapshot so adaptive strategies do not cold-start.
6. **Call `engine.route(context, routes, metrics)`** to get a `RoutingDecision`. Use `selected_route` as the execution target.
7. **Execute the payment** through your existing gateway integration. Measure wall-clock latency and capture realized cost if available.
8. **Call `engine.recordOutcome(...)`** with the actual result. Adaptive strategies (`epsilon_bandit`, `thompson`, `contextual_bandit`, `predictive_failure`) learn from this feedback; skipping it prevents improvement.
9. **Persist `engine.snapshotState()`** on a schedule or after batches of outcomes so restarts and deploys preserve learning state.

### Mapping Your Data

Translate your domain objects into the four framework types before calling the engine:

| Your domain field | Framework field | Notes |
|---|---|---|
| Transaction amount | `PaymentContext.amount` | Numeric; used by contextual strategies |
| Payment method type | `PaymentContext.payment_method` | e.g. `card`, `wallet`, `bank_transfer` |
| Issuer / payer bank | `PaymentContext.payer_bank` | Nullable; used by `ContextualBanditRouter` |
| Market / country bucket | `PaymentContext.region` | Host-defined label |
| Request timestamp | `PaymentContext.timestamp` | ISO string or `Date` |
| Processor route key | `RouteDefinition.name` | Must match metrics keys |
| Unit cost / fee | `RouteDefinition.cost` | Same units across all routes |
| Throughput headroom | `RouteDefinition.capacity` | `<= 0` excludes the route |
| Recent success fraction | `RouteMetrics.success_rate` | Value in `[0, 1]` |
| Recent failure fraction | `RouteMetrics.error_rate` | Value in `[0, 1]` |
| Rolling avg latency | `RouteMetrics.avg_latency` | Milliseconds recommended |
| Sample count | `RouteMetrics.sample_size` | Evidence behind the metric |

### Integration Example (TypeScript)

Wrap the engine in a long-lived service object inside your orchestration layer:

```typescript
import { RouterEngine, type PaymentContext, type RouteDefinition, type RouteMetrics } from "smart-routing-algorithms";

type PaymentRequest = {
  amount: number;
  paymentMethod: string;
  payerBank: string | null;
  region: string;
  timestamp: string;
};

type ExecutionResult = {
  success: boolean;
  latencyMs: number;
  cost: number;
};

class PaymentRouterService {
  private engine: RouterEngine;

  constructor(
    private readonly routeStore: { listAvailableRoutes(req: PaymentRequest): Promise<RouteDefinition[]> },
    private readonly metricsStore: { loadRecentMetrics(): Promise<Record<string, RouteMetrics>> },
    private readonly stateStore: { load(key: string): Promise<Record<string, unknown> | null>; save(key: string, state: Record<string, unknown>): Promise<void> },
    private readonly executePayment: (req: PaymentRequest, routeName: string) => Promise<ExecutionResult>,
    strategyName = "thompson",
    strategyConfig: Record<string, unknown> = {},
  ) {
    this.engine = new RouterEngine(strategyName, strategyConfig);
  }

  async init(): Promise<void> {
    const saved = await this.stateStore.load("router-engine");
    if (saved != null) {
      this.engine.restoreState(saved);
    }
  }

  async routeAndExecute(request: PaymentRequest) {
    const context: PaymentContext = {
      amount: request.amount,
      payment_method: request.paymentMethod,
      payer_bank: request.payerBank,
      region: request.region,
      timestamp: request.timestamp,
    };

    const routes = await this.routeStore.listAvailableRoutes(request);
    if (routes.length === 0) {
      throw new Error("No eligible routes; apply your host fallback policy");
    }

    const metrics = await this.metricsStore.loadRecentMetrics();
    const decision = this.engine.route(context, routes, metrics);
    const execution = await this.executePayment(request, decision.selected_route);

    this.engine.recordOutcome(
      decision.selected_route,
      execution.success,
      execution.latencyMs,
      execution.cost,
    );

    await this.stateStore.save("router-engine", this.engine.snapshotState());
    return { decision, execution };
  }
}
```

Key integration choices visible in this pattern:

- **One engine instance per isolation boundary** (global, per-merchant, per-region). Do not share adaptive state across unrelated traffic unless intentional.
- **Restore on startup, snapshot after outcomes** (or every N outcomes) so bandit and Thompson strategies retain learned rewards.
- **Host fallback stays outside the library** when no routes qualify or execution fails catastrophically.
- **Always call `recordOutcome`**, even on failure, so predictive and adaptive strategies can react to degradation.

### Integration Example (Go)

```go
engine, err := smartrouter.NewRouterEngineFromRegistry("thompson", nil)
if err != nil {
    log.Fatal(err)
}

ctx := smartrouter.PaymentContext{
    Amount:        payment.Amount,
    PaymentMethod: payment.Method,
    PayerBank:     payment.Bank,
    Region:        payment.Region,
    Timestamp:     payment.Timestamp,
}

decision, err := engine.Route(ctx, routes, metrics)
if err != nil {
    // handle: no eligible routes, invalid confidence, etc.
}

result := executeViaGateway(payment, decision.SelectedRoute)

cost := result.Cost
engine.RecordOutcome(decision.SelectedRoute, result.Success, result.LatencyMs, &cost)

snapshot := engine.SnapshotState()
// persist snapshot in your storage layer
```

### Registered Strategy Names

Load strategies by name through `new RouterEngine("name", config)` or `RouterEngine.fromRegistry("name", config)`:

| Name | Class | Best for |
|---|---|---|
| `weighted` | `WeightedRouter` | Deterministic baseline; transparent scoring |
| `bandit` / `epsilon_bandit` | `EpsilonBanditRouter` | Lightweight online learning with explicit exploration |
| `thompson` | `ThompsonSamplingRouter` | Probabilistic exploration driven by uncertainty |
| `contextual_bandit` | `ContextualBanditRouter` | Route quality varies by bank, method, amount, or time |
| `predictive_failure` | `PredictiveFailureRouter` | Avoid routes degrading before hard failure |

Configuration-driven setup (no code change to swap strategies):

```typescript
const engine = new RouterEngine(process.env.ROUTING_STRATEGY ?? "weighted", {
  success_weight: 0.40,
  latency_weight: 0.25,
  cost_weight: 0.20,
  error_weight: 0.15,
});
```

For `ContextualBanditRouter`, pass bank affinity and route preferences in config:

```typescript
const engine = new RouterEngine("contextual_bandit", {
  bankAffinityBonus: 0.12,
  routePreferences: {
    route_a: ["BankA", "BankC"],
    route_b: ["BankB"],
  },
});
```

### Custom Strategies

Implement `BaseRoutingStrategy` (or Go `RoutingStrategy`) and register it at startup:

```typescript
import { BaseRoutingStrategy, StrategyRegistry, RouterEngine } from "smart-routing-algorithms";

class MyCustomRouter extends BaseRoutingStrategy {
  chooseRoute(context, routes, metrics) { /* ... */ }
  recordOutcome(routeName, success, latencyMs, cost) { /* ... */ }
  snapshotState() { return {}; }
  restoreState(state) { /* ... */ }
}

StrategyRegistry.register("my_custom", () => new MyCustomRouter(), { overwrite: true });
const engine = new RouterEngine("my_custom");
```

### Production Rollout Checklist

1. Start with `weighted` as a deterministic baseline you can explain to operations.
2. Benchmark candidate strategies offline using the built-in simulator (`src/benchmark/`).
3. Run adaptive strategies in shadow mode: log what they would have chosen without executing.
4. Enable for a small traffic slice; persist strategy state to avoid cold starts.
5. Monitor success rate, latency, and cost against the baseline before full rollout.

See [docs/integration.md](docs/integration.md) for persistence patterns, concurrency guidance, and fallback policies.

## Core Concepts

### `PaymentContext`

Describes the payment being routed.

- `amount`
- `payment_method`
- `payer_bank`
- `region`
- `timestamp`

### `RouteDefinition`

Describes a route candidate available to the engine.

- `name`
- `cost`
- `capacity`

### `RouteMetrics`

Represents the host's current view of route performance.

- `success_rate`
- `error_rate`
- `avg_latency`
- `sample_size`

### `RoutingDecision`

Returned by every strategy.

- `selected_route`
- `score`
- `confidence`

## Built-In Strategies

- `WeightedRouter`
- `EpsilonBanditRouter`
- `ThompsonSamplingRouter`
- `ContextualBanditRouter`
- `PredictiveFailureRouter`

Use them when:

- `WeightedRouter`: you want transparent deterministic scoring
- `EpsilonBanditRouter`: you want lightweight online learning with explicit exploration
- `ThompsonSamplingRouter`: you want probabilistic exploration driven by uncertainty
- `ContextualBanditRouter`: route quality changes by bank, payment method, amount, or time
- `PredictiveFailureRouter`: you want to avoid routes that are starting to degrade before they hard-fail

## Quick Start (Library Development)

These commands are for working on this repository locally. If you want to integrate the library into your own payment system, see [Using in Your Project](#using-in-your-project) above.

```bash
npm install
npm run build
npm test
npm run example
```

```typescript
import { RouterEngine } from "smart-routing-algorithms";

const context = {
  amount: 149.99,
  payment_method: "card",
  payer_bank: "BankA",
  region: "US",
  timestamp: "2026-03-16T09:30:00Z",
};

const routes = [
  { name: "route_a", cost: 0.32, capacity: 1000 },
  { name: "route_b", cost: 0.18, capacity: 1000 },
];

const metrics = {
  route_a: { success_rate: 0.97, error_rate: 0.03, avg_latency: 180, sample_size: 2400 },
  route_b: { success_rate: 0.93, error_rate: 0.07, avg_latency: 95, sample_size: 2500 },
};

const engine = new RouterEngine("thompson");
const decision = engine.route(context, routes, metrics);

console.log(decision.selected_route, decision.score, decision.confidence);

engine.recordOutcome(decision.selected_route, true, 112, 0.18);
```

### Load a Strategy by Instance

```typescript
import { ContextualBanditRouter, RouterEngine } from "smart-routing-algorithms";

const engine = new RouterEngine(
  new ContextualBanditRouter({
    routePreferences: {
      route_a: ["BankA"],
      route_b: ["BankB"],
    },
  }),
);
```

### Persist Strategy State

```typescript
const snapshot = engine.snapshotState();
engine.restoreState(snapshot);
```

## Repository Layout

```text
smart-routing-algorithms/
  src/
    core/         # Engine, strategy base class, registry
    models/       # Typed contracts used by the engine
    strategies/   # Built-in strategy plugins
    benchmark/    # Traffic simulation and comparison tools
    utils/        # RNG and math helpers
  sdk/go/         # Optional Go SDK wrapper
  examples/       # Example integrations
  docs/           # Product documentation
  tests/          # Vitest unit tests
```

## Documentation Map

- [docs/architecture.md](docs/architecture.md): product architecture, boundaries, and component model
- [docs/usage.md](docs/usage.md): how to use the library day to day
- [docs/integration.md](docs/integration.md): how to embed it into an existing orchestration system
- [docs/algorithms.md](docs/algorithms.md): algorithm intuition, formulas, tradeoffs, and strategy selection
- [docs/benchmarking.md](docs/benchmarking.md): simulation, comparison, and report interpretation

## Plugin Architecture

Strategies follow the `BaseRoutingStrategy` contract:

```typescript
abstract class BaseRoutingStrategy {
  abstract chooseRoute(context, routes, metrics): RoutingDecision;
  abstract recordOutcome(routeName, success, latencyMs, cost?): void;
  abstract snapshotState(): Record<string, unknown>;
  abstract restoreState(state: Record<string, unknown>): void;
}
```

Strategies can be:

- instantiated directly
- loaded by name from `StrategyRegistry`
- registered dynamically by external plugins

```typescript
import { RouterEngine, StrategyRegistry, WeightedRouter } from "smart-routing-algorithms";

StrategyRegistry.register("weighted_custom", (config) => new WeightedRouter(config), { overwrite: true });
const engine = new RouterEngine("weighted_custom");
```

## Benchmarking

The benchmark framework simulates transaction traffic and compares strategies on:

- success rate
- average latency
- average cost
- cost impact versus cheapest route

See [docs/benchmarking.md](docs/benchmarking.md) for full setup and analysis guidance.

## Testing

GitHub Actions runs automated checks on every push and pull request through `.github/workflows/ci.yml`.

```bash
npm run build
npm test
cd sdk/go && go test -modfile=go.ci.mod ./...
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
