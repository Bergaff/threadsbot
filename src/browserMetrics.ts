export interface BrowserBreakdown { purpose: string; seconds: number; launches: number }
const labels: Record<string, string> = {
  profile: "Профили сайта", more: "Загрузить ещё", bot_posts: "Посты бота",
  comments: "Комментарии сайта и старые данные бота", bot_comments: "Комментарии бота (новый учёт)", diagnostics: "Диагностика", account_check: "Проверка аккаунтов",
  keepalive: "Keep-Alive", tracking: "Мониторинг авторов",
};
/** Не выдаём прошлые запуски без меток за нулевые затраты. */
export function formatBrowserBreakdown(rows: BrowserBreakdown[] | null): string {
  if (!rows) return "Данные о распределении недоступны";
  if (!rows.length) return "Разбивка начнёт накапливаться после обновления";
  return rows.filter(r => r.launches > 0).sort((a,b) => b.seconds-a.seconds)
    .map(r => `${labels[r.purpose] || "Другое"}: ${(r.seconds / 60).toFixed(1)} мин (${r.launches} сесс.)`).join(" · ");
}

export interface LifecycleRow {
  purpose: string; period: "24h" | "7d"; attempts: number; launched: number; launchErrors: number;
  initErrors: number; closed: number; closeErrors: number; retries: number; rateLimits: number; seconds: number;
  secondAccounts?: number; retryPlans?: number; logoutPlans?:number; incompletePlans?:number; timeoutPlans?:number;
  usefulRescans?:number; addedRescan?:number; addedAccount?:number;
  gotoMs?:number; selectorMs?:number; initialWaitMs?:number; collectMs?:number; retryWaitMs?:number; recollectMs?:number;
}
/** Учтены лишь завершившиеся попытки; аварийные остановки могут отсутствовать. */
export function formatBrowserLifecycle(rows: LifecycleRow[] | null, version: string): string {
  if (!rows) return "Диагностика запусков недоступна";
  if (!rows.length) return `Диагностика запусков версии ${version}: данных пока нет`;
  const names: Record<string, string> = { ...labels, unlabelled: "Без метки" };
  return [`Версия ${version}; скользящие UTC-окна, только завершённые попытки:`, ...rows.map(r => {
    let line = `${r.period} ${names[r.purpose] || "Без метки"}: учтено ${r.attempts}, launch ${r.launched}, ошибка launch ${r.launchErrors}, ошибка инициализации ${r.initErrors}, закрыто ${r.closed}, ошибка close ${r.closeErrors}, повторы запуска ${r.retries}, отказы по лимиту ${r.rateLimits}, ${r.seconds.toFixed(0)} с`;
    if (r.purpose === "comments" || r.purpose === "bot_comments") {
      const secs=(n?:number)=>(Number(n || 0)/1000).toFixed(1);
      line += `; 2+ аккаунт ${r.secondAccounts||0}, намечено повторов ${r.retryPlans||0} (logout ${r.logoutPlans||0}, неполно ${r.incompletePlans||0}, timeout ${r.timeoutPlans||0}); пересбор добавил ответы ${r.usefulRescans||0} раз / ${r.addedRescan||0} ответов, другой аккаунт +${r.addedAccount||0}; этапы суммарно: открытие ${secs(r.gotoMs)} с, ожидание DOM ${secs(r.selectorMs)} с, первое ожидание ${secs(r.initialWaitMs)} с, сбор ${secs(r.collectMs)} с, ожидание повтора ${secs(r.retryWaitMs)} с, пересбор ${secs(r.recollectMs)} с`;
    }
    return line;
  }), "Незавершённые попытки и отключённая диагностика не учтены; не счёт Cloudflare."].join("\n");
}
