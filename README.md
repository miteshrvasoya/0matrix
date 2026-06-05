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

## Quick Start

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
