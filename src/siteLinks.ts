import type { Env } from "./config";

/**
 * Ссылки из Telegram-бота на сайт (pr104). С UTM-метками, чтобы в Метрике переходы из бота
 * были видны отдельным источником, а не «прямыми заходами» (Telegram не передаёт referrer).
 */
export type BotSiteCampaign = "posts" | "limit" | "comments_limit";

export function siteBase(env: Pick<Env, "SITE_URL">): string {
  return String(env.SITE_URL || "https://threadsviewer.online").replace(/\/+$/, "");
}

export function siteProfileUrl(env: Pick<Env, "SITE_URL">, username: string, campaign: BotSiteCampaign, lang = "ru"): string {
  const u = String(username || "").replace(/^@/, "").toLowerCase();
  const q = new URLSearchParams();
  if (lang !== "ru") q.set("lang", "en");
  q.set("utm_source", "telegram_bot");
  q.set("utm_medium", "bot");
  q.set("utm_campaign", campaign);
  return `${siteBase(env)}/@${encodeURIComponent(u)}?${q.toString()}`;
}

/** Подпись кнопки: русский для ru, английский для остальных языков бота (сайт есть только на ru/en) */
export function siteButtonText(username: string, lang: string, kind: "open" | "free"): string {
  const u = "@" + String(username || "").replace(/^@/, "");
  if (lang === "ru") return kind === "free" ? `🌐 Смотреть ${u} бесплатно на сайте` : `🌐 Открыть ${u} на сайте`;
  return kind === "free" ? `🌐 View ${u} free on the website` : `🌐 Open ${u} on the website`;
}

/** Кнопка-ссылка на профиль на сайте для inline-клавиатуры бота */
export function siteProfileButton(env: Pick<Env, "SITE_URL">, username: string, lang: string, campaign: BotSiteCampaign): { text: string; url: string } {
  return { text: siteButtonText(username, lang, campaign === "posts" ? "open" : "free"), url: siteProfileUrl(env, username, campaign, lang) };
}
