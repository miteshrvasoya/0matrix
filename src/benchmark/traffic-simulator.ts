import type { PaymentContext } from "../models/payment-context.js";
import type { RouteDefinition } from "../models/route-definition.js";
import type { RouteMetrics } from "../models/route-metrics.js";
import { SeededRng } from "../utils/rng.js";

export interface SimulatedOutcome {
  success: boolean;
  latencyMs: number;
  cost: number;
}

export interface TrafficSimulatorConfig {
  routeTruth: Readonly<Record<string, RouteMetrics>>;
  paymentMethods?: readonly string[];
  regions?: readonly string[];
  amountRange?: readonly [number, number];
  seed?: number;
}

export class TrafficSimulator {
  private readonly routeTruth: Record<string, RouteMetrics>;
  private readonly paymentMethods: readonly string[];
  private readonly regions: readonly string[];
  private readonly amountMin: number;
  private readonly amountMax: number;
  private readonly rng: SeededRng;

  constructor(config: TrafficSimulatorConfig) {
    const amountRange = config.amountRange ?? [5, 500];
    if (amountRange[0] <= 0 || amountRange[1] <= amountRange[0]) {
      throw new Error("amountRange must be (min>0, max>min)");
    }

    this.routeTruth = { ...config.routeTruth };
    this.paymentMethods = config.paymentMethods ?? ["card", "bank_transfer", "wallet"];
    this.regions = config.regions ?? ["US", "EU", "APAC"];
    this.amountMin = amountRange[0];
    this.amountMax = amountRange[1];
    this.rng = new SeededRng(config.seed ?? 42);
  }

  generateBatch(count: number): PaymentContext[] {
    if (count <= 0) {
      throw new Error("count must be > 0");
    }
    return Array.from({ length: count }, () => this.generateContext());
  }

  generateContext(): PaymentContext {
    return {
      amount:
        Math.round((this.rng.next() * (this.amountMax - this.amountMin) + this.amountMin) * 100) / 100,
      payment_method: this.rng.choice([...this.paymentMethods]),
      payer_bank: null,
      region: this.rng.choice([...this.regions]),
      timestamp: new Date().toISOString(),
    };
  }

  simulateOutcome(route: RouteDefinition): SimulatedOutcome {
    const truth = this.routeTruth[route.name] ?? {
      success_rate: 0.5,
      error_rate: 0.5,
      avg_latency: 900,
      sample_size: 0,
    };

    const successRate = Math.max(0, Math.min(1, truth.success_rate));
    const success = this.rng.next() <= successRate;
    const stdDev = Math.max(5, truth.avg_latency * 0.15);
    const latencyMs = Math.max(5, gaussian(this.rng) * stdDev + truth.avg_latency);

    return { success, latencyMs, cost: route.cost };
  }
}

function gaussian(rng: SeededRng): number {
  const u1 = Math.max(rng.next(), 1e-12);
  const u2 = rng.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
