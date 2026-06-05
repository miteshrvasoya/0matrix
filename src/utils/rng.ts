import { createHash } from "node:crypto";

function gaussian(rng: SeededRng): number {
  const u1 = Math.max(rng.next(), 1e-12);
  const u2 = rng.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function gammaSample(shape: number, rng: SeededRng): number {
  if (shape <= 0) {
    throw new Error("shape must be > 0");
  }
  if (shape < 1) {
    return gammaSample(shape + 1, rng) * Math.pow(rng.next(), 1 / shape);
  }

  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    const x = gaussian(rng);
    const v = Math.pow(1 + c * x, 3);
    if (v <= 0) {
      continue;
    }
    const u = rng.next();
    if (u < 1 - 0.0331 * x ** 4) {
      return d * v;
    }
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

export function betaSample(alpha: number, beta: number, rng: SeededRng): number {
  const x = gammaSample(alpha, rng);
  const y = gammaSample(beta, rng);
  return x / (x + y);
}

export function stableSeed(payload: string): number {
  const digest = createHash("sha256").update(payload, "utf8").digest("hex");
  return Number.parseInt(digest.slice(0, 16), 16);
}

/** Mulberry32 PRNG — deterministic across platforms for a given seed. */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  choice<T>(values: readonly T[]): T {
    const index = Math.floor(this.next() * values.length);
    const value = values[index];
    if (value === undefined) {
      throw new Error("choice called with empty array");
    }
    return value;
  }
}
