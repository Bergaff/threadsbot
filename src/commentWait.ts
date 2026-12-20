/** Возвращаемся раньше только если уже собрана целевая порция уникальных ответов.
 * При неизвестном счётчике ждём весь прежний интервал, чтобы не обрезать ответы. */
export async function waitForCommentTarget(
  delayMs: number, getCounts: () => { count: number; expected: number | null }, amount: number,
  sleep: (ms:number)=>Promise<unknown>, now:()=>number = Date.now
): Promise<void> {
  const deadline=now()+delayMs;
  while (true) {
    const {count,expected}=getCounts();
    if (expected !== null && expected > 0 && count >= Math.min(expected,amount)) return;
    const left=deadline-now();
    if (left <= 0) return;
    await sleep(Math.min(250,left));
  }
}
