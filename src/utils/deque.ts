/** Fixed-capacity FIFO queue mirroring Python's collections.deque(maxlen=n). */
export class FixedDeque<T> {
  private readonly items: T[] = [];

  constructor(private readonly maxLen: number) {
    if (maxLen <= 0) {
      throw new Error("maxLen must be > 0");
    }
  }

  append(value: T): void {
    this.items.push(value);
    if (this.items.length > this.maxLen) {
      this.items.shift();
    }
  }

  popleft(): T | undefined {
    return this.items.shift();
  }

  get length(): number {
    return this.items.length;
  }

  toArray(): T[] {
    return [...this.items];
  }

  static fromArray<T>(values: readonly T[], maxLen: number): FixedDeque<T> {
    const deque = new FixedDeque<T>(maxLen);
    for (const value of values) {
      deque.append(value);
    }
    return deque;
  }
}
