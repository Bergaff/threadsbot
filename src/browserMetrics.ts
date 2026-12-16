export interface BrowserBreakdown { purpose: string; seconds: number; launches: number }
const labels: Record<string, string> = {
  profile: "Профили сайта", more: "Загрузить ещё", bot_posts: "Посты бота",
  comments: "Комментарии сайта и бота", diagnostics: "Диагностика", account_check: "Проверка аккаунтов",
  keepalive: "Keep-Alive", tracking: "Мониторинг авторов",
};
/** Не выдаём прошлые запуски без меток за нулевые затраты. */
export function formatBrowserBreakdown(rows: BrowserBreakdown[] | null): string {
  if (!rows) return "Данные о распределении недоступны";
  if (!rows.length) return "Разбивка начнёт накапливаться после обновления";
  return rows.filter(r => r.launches > 0).sort((a,b) => b.seconds-a.seconds)
    .map(r => `${labels[r.purpose] || "Другое"}: ${(r.seconds / 60).toFixed(1)} мин (${r.launches} сесс.)`).join(" · ");
}
