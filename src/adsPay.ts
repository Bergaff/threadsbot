/**
 * Скрытая страница оплаты рекламы: /ads/pay (pr108).
 *
 * На сайте ссылок на неё нет, в sitemap её нет, поисковикам закрыта (noindex).
 * Сценарий: договорились с рекламодателем в Telegram -> отправили ему ссылку
 *   https://threadsviewer.online/ads/pay?amount=5000&for=Баннер%207%20дней
 * Он платит картой или по СБП через кассу RollyPay, вам в бот приходит уведомление.
 * Ссылку удобно собрать в админке (блок «Касса RollyPay» -> «Ссылка на оплату рекламы»).
 */
type Lang = "ru" | "en";
import { ADS_CONTACT_URL } from "./rtb";

export const ADS_MIN_RUB = 100;
export const ADS_MAX_RUB = 300_000;
export const ADS_PATH = "/ads/pay";
/** pr110: оплата рекламы в евро (иностранные карты, RollyPay intl_card) */
export const ADS_MIN_EUR = 5;
export const ADS_MAX_EUR = 3_000;
export type AdsCur = "rub" | "eur";
export function parseAdsCur(raw: unknown): AdsCur { return String(raw ?? "").toLowerCase() === "eur" ? "eur" : "rub"; }
function limits(cur: AdsCur): [number, number] { return cur === "eur" ? [ADS_MIN_EUR, ADS_MAX_EUR] : [ADS_MIN_RUB, ADS_MAX_RUB]; }
export function fmtAdsSum(n: number, cur: AdsCur, lang: Lang): string {
  return cur === "eur" ? `€${n.toLocaleString("en-US")}` : `${n.toLocaleString(lang === "en" ? "en-US" : "ru-RU")} ${lang === "en" ? "RUB" : "₽"}`;
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

/** Сумма рекламы: целое число в пределах лимитов валюты (рубли 100..300 000, евро 5..3 000), иначе null. */
export function parseAdsAmount(raw: unknown, cur: AdsCur = "rub"): number | null {
  const [min, max] = limits(cur);
  const s = String(raw ?? "").replace(/[\s\u00a0]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Math.round(Number(s));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/** Короткое поле от пользователя (назначение, контакт): без переводов строк и управляющих символов. */
export function cleanAdsField(raw: unknown, max: number): string {
  return String(raw ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export interface AdsPayForm {
  amount: number | null;
  cur?: AdsCur;
  purpose: string;
  contact: string;
  error?: string;
}

const T = {
  ru: {
    title: "Оплата рекламы",
    intro: "Оплата размещения рекламы на threadsviewer.online. Сумму и формат сначала согласуйте с нами в Telegram.",
    contactUs: "Связаться",
    amount: (cur: AdsCur) => (cur === "eur" ? "Сумма, €" : "Сумма, ₽"),
    purpose: "За что",
    purposePh: "Например: баннер на главной, 7 дней",
    contact: "Ваш Telegram или другой контакт",
    contactPh: "@username",
    submit: "Перейти к оплате",
    secure: "Оплата картой или по СБП через платёжный сервис RollyPay. Данные карты на наш сайт не попадают.",
    secureEur: "Оплата иностранной картой Visa / Mastercard в евро через платёжный сервис RollyPay. Данные карты на наш сайт не попадают.",
    badAmount: (min: number, max: number, cur: AdsCur) => `Укажите сумму от ${min} до ${max.toLocaleString("ru-RU")} ${cur === "eur" ? "€" : "₽"}.`,
    noContact: "Укажите контакт, чтобы мы знали, чей это платёж.",
  },
  en: {
    title: "Pay for advertising",
    intro: "Payment for an ad placement on threadsviewer.online. Please agree on the price and format with us in Telegram first.",
    contactUs: "Contact us",
    amount: (cur: AdsCur) => (cur === "eur" ? "Amount, EUR" : "Amount, RUB"),
    purpose: "What for",
    purposePh: "E.g. banner on the home page, 7 days",
    contact: "Your Telegram or other contact",
    contactPh: "@username",
    submit: "Proceed to payment",
    secure: "Card or SBP payment via the RollyPay payment service. Card details never reach our site.",
    secureEur: "International Visa / Mastercard payment in euros via the RollyPay payment service. Card details never reach our site.",
    badAmount: (min: number, max: number, cur: AdsCur) => `Enter an amount from ${min} to ${max.toLocaleString("en-US")} ${cur === "eur" ? "EUR" : "RUB"}.`,
    noContact: "Please leave a contact so we know whose payment it is.",
  },
};

export function adsErrorText(lang: Lang, kind: "amount" | "contact", cur: AdsCur = "rub"): string {
  const t = T[lang === "en" ? "en" : "ru"];
  const [min, max] = limits(cur);
  return kind === "amount" ? t.badAmount(min, max, cur) : t.noContact;
}

export function renderAdsPayBody(lang: Lang, form: AdsPayForm, cardReady: boolean): string {
  const t = T[lang === "en" ? "en" : "ru"];
  const cur: AdsCur = form.cur || "rub";
  const [min, max] = limits(cur);
  const stub = cardReady
    ? ""
    : `<p class="donate-note" style="border-left-color:#f59e0b;">${lang === "en" ? "Card payments are being connected. Please write to us in Telegram." : "Приём карт ещё подключается. Пока напишите нам в Telegram."}</p>`;
  return `
  <div class="donate">
    <div class="donate-box">
      <h1>${esc(t.title)}</h1>
      <p>${esc(t.intro)}</p>
      <p><a href="${ADS_CONTACT_URL}" target="_blank" rel="noopener nofollow" style="color:#93c5fd;">${esc(t.contactUs)}: t.me/olekksiy</a></p>
      ${stub}
    </div>
    <form class="donate-box" method="POST" action="${ADS_PATH}">
      <input type="hidden" name="lang" value="${lang}">
      ${cur === "eur" ? '<input type="hidden" name="cur" value="eur">' : ""}
      ${form.error ? `<p class="ads-error">${esc(form.error)}</p>` : ""}
      <label class="ads-label" for="adsAmount">${esc(t.amount(cur))}</label>
      <input class="ads-input" id="adsAmount" name="amount" type="number" inputmode="numeric" min="${min}" max="${max}" step="1" required value="${form.amount ?? ""}">
      <label class="ads-label" for="adsPurpose">${esc(t.purpose)}</label>
      <input class="ads-input" id="adsPurpose" name="for" type="text" maxlength="120" placeholder="${esc(t.purposePh)}" value="${esc(form.purpose)}">
      <label class="ads-label" for="adsContact">${esc(t.contact)}</label>
      <input class="ads-input" id="adsContact" name="contact" type="text" maxlength="64" required placeholder="${esc(t.contactPh)}" value="${esc(form.contact)}">
      <button type="submit" class="pay-submit"${cardReady ? "" : " disabled"}>${esc(t.submit)}</button>
      <div class="pay-secure">${esc(cur === "eur" ? t.secureEur : t.secure)}</div>
    </form>
  </div>`;
}

export function renderAdsPayResultBody(lang: Lang, amount: number | null, kind: "thanks" | "fail" | "error", cur: AdsCur = "rub"): string {
  const isEn = lang === "en";
  const sum = amount ? `<b>${esc(fmtAdsSum(amount, cur, lang))}</b>` : "";
  const H = {
    thanks: isEn ? "Thank you! Payment received" : "Спасибо! Оплата принята",
    fail: isEn ? "The payment did not go through" : "Оплата не прошла",
    error: isEn ? "Payment is temporarily unavailable" : "Оплата временно недоступна",
  }[kind];
  const P = {
    thanks: isEn
      ? `If the payment ${sum} went through, we will see it within a few minutes and contact you about the placement.`
      : `Если оплата ${sum} прошла, мы увидим её в течение нескольких минут и свяжемся с вами по размещению.`,
    fail: isEn
      ? `The payment ${sum} was cancelled or the payment time ran out. No money was charged.`
      : `Платёж ${sum} отменён или истекло время оплаты. Деньги не списаны.`,
    error: isEn
      ? `We could not open the payment page ${sum}. Please try again in a few minutes or write to us in Telegram.`
      : `Не получилось открыть страницу оплаты ${sum}. Попробуйте через несколько минут или напишите нам в Telegram.`,
  }[kind];
  const back = kind === "thanks"
    ? `<a href="/?lang=${lang}" style="color:#93c5fd;">&larr; ${isEn ? "Back to the site" : "На сайт"}</a>`
    : `<a href="${ADS_PATH}?lang=${lang}${amount ? `&amp;amount=${amount}` : ""}${cur === "eur" ? "&amp;cur=eur" : ""}" style="color:#93c5fd;">&larr; ${isEn ? "Try again" : "Попробовать ещё раз"}</a>`;
  return `
  <div class="pay-stub${kind === "thanks" ? " pay-ok" : ""}">
    <h1>${H}</h1>
    <p>${P}</p>
    <p><a href="${ADS_CONTACT_URL}" target="_blank" rel="noopener nofollow" style="color:#93c5fd;">Telegram: t.me/olekksiy</a></p>
    <p style="margin-top:16px;">${back}</p>
  </div>`;
}

export const ADS_PAY_CSS = `
  .ads-label { display: block; font-size: 0.82rem; font-weight: 700; color: #e5e7eb; margin: 10px 0 5px; }
  .ads-input { width: 100%; box-sizing: border-box; padding: 10px 12px; background: #181818; border: 1px solid #333; color: #fff; font-size: 0.95rem; font-family: inherit; }
  .ads-input:focus { outline: none; border-color: #3b82f6; }
  .ads-error { color: #fca5a5 !important; border-left: 2px solid #ef4444; padding-left: 10px; }
  .pay-submit:disabled { opacity: 0.5; cursor: not-allowed; }
  html[data-theme="light"] .ads-label { color: #1e1913; }
  html[data-theme="light"] .ads-input { background: #f3eee6; border-color: #b8ad9b; color: #1e1913; }
  html[data-theme="light"] .ads-error { color: #9b1c1c !important; }
`;
