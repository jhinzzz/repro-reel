/**
 * Fixed-capacity ring buffer with O(1) push and chronological iteration.
 */
export class RingBuffer<T> {
  private readonly capacity: number;
  private readonly items: (T | undefined)[];
  private head = 0;
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError(`RingBuffer capacity must be a positive integer, got ${capacity}`);
    }
    this.capacity = capacity;
    this.items = new Array<T | undefined>(capacity);
  }

  push(item: T): void {
    const idx = (this.head + this.count) % this.capacity;
    if (this.count < this.capacity) {
      this.items[idx] = item;
      this.count++;
    } else {
      this.items[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  toArray(): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.count; i++) {
      const idx = (this.head + i) % this.capacity;
      const val = this.items[idx];
      if (val !== undefined) {
        out.push(val);
      }
    }
    return out;
  }

  get size(): number {
    return this.count;
  }

  get maxCapacity(): number {
    return this.capacity;
  }

  clear(): void {
    this.items.fill(undefined);
    this.head = 0;
    this.count = 0;
  }
}
