/** Только одновременная работа внутри одного экземпляра; результатов после завершения не хранит. */
export class CommentFlights<T> {
  private flights = new Map<string, Promise<T>>();

  has(key: string): boolean { return this.flights.has(key); }

  run(key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.flights.get(key);
    if (existing) return existing;
    const pending = Promise.resolve().then(load);
    this.flights.set(key, pending);
    // Обработчик cleanup не создаёт необработанный rejected promise при ошибке.
    pending.then(() => this.clear(key, pending), () => this.clear(key, pending));
    return pending;
  }

  private clear(key: string, pending: Promise<T>) {
    if (this.flights.get(key) === pending) this.flights.delete(key);
  }
}

/** Ключ только для стабильного кода поста, с разделением вариантов и уровня доступа. */
export function commentFlightKey(input: { username: string; code: string; replies: string | null; refresh: boolean; access: string; language: string }): string {
  return JSON.stringify([input.username, input.code, input.replies, input.refresh, input.access, input.language]);
}
