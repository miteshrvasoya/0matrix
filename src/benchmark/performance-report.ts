import { writeFileSync } from "node:fs";
import type { StrategyBenchmarkResult } from "./strategy-benchmark.js";

export interface StrategyRunStats {
  strategy: string;
  successRate: number;
  avgLatencyMs: number;
  avgCost: number;
  costImpactVsCheapest: number;
  transactions: number;
}

export class BenchmarkReport {
  constructor(public readonly runs: StrategyRunStats[]) {}

  toDict(): { runs: StrategyRunStats[] } {
    return { runs: this.runs };
  }

  toJson(): string {
    return JSON.stringify(this.toDict(), null, 2);
  }

  writeJson(path: string): string {
    writeFileSync(path, this.toJson(), "utf8");
    return path;
  }

  printConsole(): void {
    console.log("Strategy                 Success    AvgLatency(ms)    AvgCost    CostImpact");
    console.log("-".repeat(76));
    for (const run of this.runs) {
      console.log(
        `${run.strategy.padEnd(24)} ` +
          `${(run.successRate * 100).toFixed(2).padStart(7)}% ` +
          `${run.avgLatencyMs.toFixed(2).padStart(16)} ` +
          `${run.avgCost.toFixed(4).padStart(10)} ` +
          `${`${run.costImpactVsCheapest.toFixed(3)}x`.padStart(11)}`,
      );
    }
  }
}

export function buildReport(results: StrategyBenchmarkResult[]): BenchmarkReport {
  return new BenchmarkReport(
    results.map((result) => ({
      strategy: result.strategyName,
      successRate: result.successRate,
      avgLatencyMs: result.avgLatencyMs,
      avgCost: result.avgCost,
      costImpactVsCheapest: result.costImpactVsCheapest,
      transactions: result.transactions,
    })),
  );
}
