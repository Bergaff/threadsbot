type Flight<T> = {
  deadline: number;
  result?: {ok:true; value:T} | {ok:false};
};

// Workers bind promises to the request that created them. Keep only data in
// isolate memory and let each follower wait using its own bounded timer.
export class RequestFlights<T> {
  private flights = new Map<string, Flight<T>>();

  private current(key:string) {
    const entry = this.flights.get(key);
    if (entry && entry.deadline <= Date.now()) {
      this.flights.delete(key);
      return;
    }
    return entry;
  }

  has(key:string) { return !!this.current(key); }

  join(key:string) {
    const entry = this.current(key);
    return entry && this.wait(entry);
  }

  private async wait(entry:Flight<T>):Promise<T> {
    let delay = 50;
    while (!entry.result && Date.now() < entry.deadline) {
      await new Promise<void>(resolve => setTimeout(resolve,delay));
      delay = Math.min(500,delay*2);
    }
    if (!entry.result?.ok) throw new Error("Shared request failed or timed out");
    return entry.result.value;
  }

  async run(key:string, load:()=>Promise<T>):Promise<T> {
    const joined = this.join(key);
    if (joined) return joined;
    const now = Date.now();
    // A disconnected owner may never run its finally clause.
    if (this.flights.size >= 128)
      for (const [k,v] of this.flights) if (v.deadline <= now) this.flights.delete(k);
    const entry:Flight<T> = {deadline:now+90_000};
    this.flights.set(key,entry);
    try {
      const value = await load();
      entry.result = {ok:true,value};
      return value;
    } catch (error) {
      entry.result = {ok:false};
      throw error;
    } finally {
      if (this.flights.get(key)===entry) this.flights.delete(key);
    }
  }
}

export { RequestFlights as CommentFlights };

/** Ключ только для стабильного кода поста, с разделением вариантов и уровня доступа. */
export function commentFlightKey(input: { username: string; code: string; replies: string | null; refresh: boolean; access: string; language: string }): string {
  return JSON.stringify([input.username, input.code, input.replies, input.refresh, input.access, input.language]);
}
