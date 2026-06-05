import type { BaseRoutingStrategy } from "./base-strategy.js";

export type StrategyFactory = (config?: Record<string, unknown>) => BaseRoutingStrategy;

const registry = new Map<string, StrategyFactory>();

export class StrategyRegistry {
  static register(
    name: string,
    factory: StrategyFactory,
    options: { overwrite?: boolean } = {},
  ): void {
    const key = name.trim().toLowerCase();
    if (!key) {
      throw new Error("strategy name must not be empty");
    }
    if (!options.overwrite && registry.has(key)) {
      throw new Error(`strategy '${key}' is already registered`);
    }
    registry.set(key, factory);
  }

  static create(name: string, config: Record<string, unknown> = {}): BaseRoutingStrategy {
    const key = name.trim().toLowerCase();
    const factory = registry.get(key);
    if (!factory) {
      throw new Error(`strategy '${key}' is not registered`);
    }

    const instance = factory(config);
    if (!instance || typeof instance.chooseRoute !== "function") {
      throw new TypeError(`factory for strategy '${key}' must return BaseRoutingStrategy`);
    }
    return instance;
  }

  static list(): string[] {
    return [...registry.keys()].sort();
  }

  static autodiscover(modulePaths: string[] = []): void {
    for (const modulePath of modulePaths) {
      // Dynamic import is left to the host; registration hooks are invoked externally.
      void modulePath;
    }
  }

  /** @internal Test helper to reset registry state. */
  static _resetForTests(): void {
    registry.clear();
  }

  /** @internal Test helper to inspect registry. */
  static _getRegistry(): ReadonlyMap<string, StrategyFactory> {
    return registry;
  }
}
