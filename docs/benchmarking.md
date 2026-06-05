# Benchmarking

The benchmark framework lets you compare routing strategies offline before changing production traffic.

## What the Benchmark Framework Does

It simulates transaction traffic and route outcomes using the same strategy contract as production:

- generate payment contexts
- ask a strategy to choose a route
- simulate execution outcome for that route
- feed the result back through `recordOutcome(...)`
- measure performance over many transactions

This is useful for:

- comparing strategies before rollout
- tuning weights and parameters
- validating new custom strategies
- regression-checking routing behavior after code changes

## Benchmark Components

### `TrafficSimulator`

Generates payment contexts and simulated execution outcomes.

It controls:

- payment methods
- regions
- amount range
- deterministic random seed
- route truth metrics used to simulate success and latency

### `StrategyBenchmarkRunner`

Runs repeated decisions over a batch of transactions.

For each strategy it:

1. builds an engine
2. generates contexts
3. chooses routes repeatedly
4. simulates route outcomes
5. updates strategy state with real outcomes
6. aggregates performance statistics

### `BenchmarkReport`

Formats benchmark output for:

- console display
- JSON export

## Metrics Reported

The current benchmark runner reports:

- `success_rate`
- `avg_latency_ms`
- `avg_cost`
- `cost_impact_vs_cheapest`
- `transactions`

Interpretation:

- higher `success_rate` is better
- lower `avg_latency_ms` is better
- lower `avg_cost` is better
- `cost_impact_vs_cheapest` shows how much more expensive the chosen routing mix was compared with always using the cheapest route

## Example Benchmark Run

```typescript
import {
  buildReport,
  ContextualBanditRouter,
  EpsilonBanditRouter,
  PredictiveFailureRouter,
  StrategyBenchmarkRunner,
  ThompsonSamplingRouter,
  TrafficSimulator,
  WeightedRouter,
} from "smart-routing-algorithms";

const routes = [
  { name: "route_a", cost: 0.25, capacity: 1000 },
  { name: "route_b", cost: 0.18, capacity: 1000 },
  { name: "route_c", cost: 0.22, capacity: 1000 },
];

const baselineMetrics = {
  route_a: { success_rate: 0.96, error_rate: 0.04, avg_latency: 160, sample_size: 2000 },
  route_b: { success_rate: 0.92, error_rate: 0.08, avg_latency: 90, sample_size: 2000 },
  route_c: { success_rate: 0.94, error_rate: 0.06, avg_latency: 120, sample_size: 2000 },
};

const simulator = new TrafficSimulator({ routeTruth: baselineMetrics, seed: 42 });
const runner = new StrategyBenchmarkRunner(routes, baselineMetrics, simulator);

const results = runner.run(
  {
    weighted: new WeightedRouter(),
    epsilon_bandit: new EpsilonBanditRouter({ seed: 42 }),
    thompson: new ThompsonSamplingRouter({ seed: 42 }),
    contextual_bandit: new ContextualBanditRouter(),
    predictive_failure: new PredictiveFailureRouter(),
  },
  5000,
);

const report = buildReport(results);
report.printConsole();
report.writeJson("benchmark_report.json");
```

## How to Read Results

### When Success Rate Wins

If one strategy has a meaningfully better success rate with acceptable latency and cost, that is usually a strong candidate for production testing.

### When Cost Wins But Success Drops

Be careful. A strategy that saves cost by selecting cheaper routes may still be a net loss if payment success falls materially.

### When Latency Improves But Success Is Flat

This is a good outcome for latency-sensitive experiences such as wallet or real-time card flows.

### When Adaptive Strategies Start Slowly

Adaptive strategies may perform worse in very short runs because they are still learning. Test both short and long horizons.

## Recommended Benchmark Scenarios

You usually want more than one benchmark scenario.

Suggested scenarios:

- stable environment with clear best route
- unstable environment where the best route changes over time
- high-cost vs high-success tradeoff environment
- issuer-sensitive or context-sensitive environment
- degradation scenario with rising latency and failures

## Benchmarking Best Practices

- use fixed seeds for reproducibility
- compare strategies on the same generated traffic
- keep route truth metrics realistic
- run enough transactions for adaptive strategies to learn
- benchmark with the same input scale and metric freshness you expect in production

## Adding a New Strategy to Benchmarking

A custom strategy automatically fits into the benchmark runner if it implements `BaseRoutingStrategy`.

```typescript
const results = runner.run({ my_strategy: new MyStrategy() }, 5000);
```

## Relationship to Production

The benchmark framework is not a replacement for production validation.

Use it for:

- narrowing down candidate strategies
- tuning weights before rollout
- catching regressions in a controlled environment

Then validate the winner in:

- shadow mode
- canary rollout
- limited traffic experiments

## Related Files

- `src/benchmark/traffic-simulator.ts`
- `src/benchmark/strategy-benchmark.ts`
- `src/benchmark/performance-report.ts`
- `tests/benchmark.test.ts`
