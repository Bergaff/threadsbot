/**
 * pr111: баннеры Adsterra (выплаты в USDT, без банка).
 *
 * Коды из кабинета Adsterra: atOptions + скрипт https://bicea.org/22/<key>. Ключи - в wrangler.toml:
 *   ADSTERRA_728X90  - над FAQ / над лентой профиля, экраны от 760 px;
 *   ADSTERRA_320X50  - то же место на телефонах;
 *   ADSTERRA_160X600 - колонки слева и справа от ленты, экраны от 1024 px;
 *   ADSTERRA_300X250 - в ленте профиля после 3-го поста, экраны уже 1024 px (телефоны, планшеты).
 *   ADSTERRA_HOST    - адрес скрипта без ключа (по умолчанию https://bicea.org/22).
 * Пустой ключ - места нет. Все ключи пустые - Adsterra выключена (заглушка «Здесь может быть ваша реклама»).
 *
 * Только баннеры: Popunder / Social Bar / Direct Link не подключаются.
 * Каждый баннер грузится в своей рамке (iframe srcdoc): у Adsterra общий глобальный atOptions,
 * и два баннера на одной странице иначе мешают друг другу. Рамка с sandbox без allow-top-navigation -
 * реклама не может увести посетителя со страницы, клики открываются в новой вкладке.
 * Если включена РСЯ, Adsterra не показывается (двух сетей сразу не ставим).
 * Подписчикам бота (режим без рекламы) рекламы нет.
 */
import type { Env } from "./config";
import { rtbEnabled } from "./rtb";

const KEY_RE = /^[a-f0-9]{32}$/;
const DEFAULT_HOST = "https://bicea.org/22";

export interface AdsterraConfig { host: string; k728: string; k320: string; k160: string; k300: string }

function key(v?: string | null): string {
  const s = String(v || "").trim().toLowerCase();
  return KEY_RE.test(s) ? s : "";
}

export function adsterraConfig(env: Env): AdsterraConfig {
  const rawHost = String(env.ADSTERRA_HOST || "").trim().replace(/\/+$/, "");
  const host = /^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9_-]+)*$/i.test(rawHost) ? rawHost : DEFAULT_HOST;
  return { host, k728: key(env.ADSTERRA_728X90), k320: key(env.ADSTERRA_320X50), k160: key(env.ADSTERRA_160X600), k300: key(env.ADSTERRA_300X250) };
}

export function adsterraEnabled(env: Env): boolean {
  if (rtbEnabled(env)) return false;
  const c = adsterraConfig(env);
  return Boolean(c.k728 || c.k320 || c.k160 || c.k300);
}

const label = (lang: string) => (lang === "en" ? "Advertisement" : "Реклама");

/** Слот над FAQ / над лентой: 728x90 на широких экранах, 320x50 на узких. */
export function adsterraMainSlot(env: Env, lang: string, contactHtml = ""): string {
  if (!adsterraEnabled(env)) return "";
  const c = adsterraConfig(env);
  if (!c.k728 && !c.k320) return "";
  return `<div class="ax-slot ax-main" data-k728="${c.k728}" data-k320="${c.k320}"><div class="ax-label">${label(lang)}</div><div class="ax-box"></div></div>${contactHtml}`;
}

/** Колонки 160x600 у краёв окна (как были у РСЯ: на месте в странице, не закреплены). */
export function adsterraRails(env: Env, lang: string, isPremium = false): string {
  if (isPremium || !adsterraEnabled(env)) return "";
  const c = adsterraConfig(env);
  if (!c.k160) return "";
  const rail = (side: "left" | "right") =>
    `<aside class="ax-rail ax-rail-${side}" aria-label="${label(lang)}"><div class="ax-slot ax-lazy" data-key="${c.k160}" data-w="160" data-h="600"><div class="ax-box"></div></div></aside>`;
  return `<div class="ax-rails">${rail("left")}${rail("right")}</div>`;
}

/**
 * Скрипт загрузки - один раз в конце страницы. feed=true - на странице профиля
 * вставлять 300x250 после 3-го поста (лента перерисовывается в браузере - следим за ней).
 */
export function adsterraScript(env: Env, lang: string, isPremium = false, feed = false): string {
  if (isPremium || !adsterraEnabled(env)) return "";
  const c = adsterraConfig(env);
  const close = "<' + '/script>";
  return `<script>
(function () {
  var HOST = ${JSON.stringify(c.host)};
  var K300 = ${JSON.stringify(feed ? c.k300 : "")};
  var LABEL = ${JSON.stringify(label(lang))};
  function mq(q) { return !!(window.matchMedia && window.matchMedia(q).matches); }
  // pr112: ?adsdebug=1 - под каждым местом пишется, что с баннером (загружен / заблокирован / сеть не дала рекламу)
  var DEBUG = /[?&]adsdebug=1/.test(location.search);
  function note(box, text, color, cls) {
    if (!DEBUG || !box) return;
    cls = cls || 'ax-debug';
    var n = box.parentNode.querySelector('.' + cls);
    if (!n) { n = document.createElement('div'); n.className = 'ax-debug ' + cls; box.parentNode.appendChild(n); }
    n.style.cssText = 'font-size:11px;line-height:1.3;padding:3px 4px;background:#111;color:' + color + ';text-align:left;word-break:break-word;';
    n.textContent = text;
  }
  function check(box, f, w, h, tries) {
    var win = null, doc = null;
    try { win = f.contentWindow; doc = f.contentDocument; } catch (e) {}
    var tag = w + 'x' + h + ': ';
    if (win && win.__axErr) {
      // скрипт сети не загрузился - почти всегда блокировщик рекламы; место не держим пустым
      note(box, tag + 'скрипт Adsterra заблокирован (блокировщик рекламы или сеть недоступна)', '#f87171');
      if (!DEBUG) { var s = box.closest('.ax-slot'); if (s) s.style.display = 'none'; }
      return;
    }
    var filled = !!(doc && doc.body && doc.body.querySelector('iframe, img, a, ins, div'));
    if (filled) { note(box, tag + 'баннер показан', '#4ade80'); return; }
    if (tries > 0) { setTimeout(function () { check(box, f, w, h, tries - 1); }, 2000); return; }
    note(box, tag + (win && win.__axOk ? 'скрипт загружен, но Adsterra не прислала рекламу (нет рекламодателя под страну/размер)' : 'скрипт так и не ответил'), '#fbbf24');
  }
  function frame(box, key, w, h) {
    if (!box || !key || box.getAttribute('data-done')) return;
    box.setAttribute('data-done', '1');
    note(box, w + 'x' + h + ': загружается...', '#93c5fd');
    var f = document.createElement('iframe');
    f.width = String(w); f.height = String(h);
    f.setAttribute('scrolling', 'no');
    f.setAttribute('title', LABEL);
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
    f.style.cssText = 'border:0;display:block;margin:0 auto;max-width:100%;overflow:hidden;';
    f.srcdoc = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}</style></head><body>' +
      '<script>atOptions={"key":"' + key + '","format":"iframe","height":' + h + ',"width":' + w + ',"params":{}};${close}' +
      '<script data-cfasync="false" onload="window.__axOk=1" onerror="window.__axErr=1" src="' + HOST + '/' + key + '">${close}</body></html>';
    box.appendChild(f);
    f.addEventListener('load', function () { setTimeout(function () { check(box, f, w, h, 4); }, 1500); });
  }
  function whenNear(el, fn) {
    if (!('IntersectionObserver' in window)) { fn(); return; }
    var io = new IntersectionObserver(function (es) {
      for (var i = 0; i < es.length; i++) if (es[i].isIntersecting) { io.disconnect(); fn(); return; }
    }, { rootMargin: '300px 0px' });
    io.observe(el);
  }
  function mains() {
    var els = document.querySelectorAll('.ax-main');
    for (var i = 0; i < els.length; i++) (function (el) {
      var wide = mq('(min-width: 760px)');
      var k728 = el.getAttribute('data-k728'), k320 = el.getAttribute('data-k320');
      var useWide = wide && k728;
      var k = useWide ? k728 : k320;
      if (!k) { el.style.display = 'none'; return; }
      el.className += useWide ? ' ax-w728' : ' ax-w320';
      whenNear(el, function () { frame(el.querySelector('.ax-box'), k, useWide ? 728 : 320, useWide ? 90 : 50); });
    })(els[i]);
  }
  function rails() {
    if (!mq('(min-width: 1024px)')) {
      if (DEBUG && window.innerWidth >= 760 && document.querySelector('.ax-rail')) note(document.querySelector('.ax-main .ax-box'), 'колонки 160x600 скрыты: окно уже 1024 px (сейчас ' + window.innerWidth + ' px)', '#fbbf24', 'ax-debug-rails');
      return;
    }
    var els = document.querySelectorAll('.ax-rail .ax-lazy');
    for (var i = 0; i < els.length; i++) (function (el) {
      whenNear(el, function () { frame(el.querySelector('.ax-box'), el.getAttribute('data-key'), 160, 600); });
    })(els[i]);
  }
  function feedAd() {
    if (!K300 || mq('(min-width: 1024px)')) return;
    var feed = document.getElementById('postsFeed');
    if (!feed) return;
    var cur = document.getElementById('axFeed');
    if (cur && feed.contains(cur)) return;
    var cards = feed.querySelectorAll('.post-card');
    if (cards.length < 3) return;
    var el = document.createElement('div');
    el.id = 'axFeed';
    el.className = 'ax-slot ax-feed';
    el.innerHTML = '<div class="ax-label">' + LABEL + '</div><div class="ax-box"></div>';
    cards[2].parentNode.insertBefore(el, cards[2].nextSibling);
    whenNear(el, function () { frame(el.querySelector('.ax-box'), K300, 300, 250); });
  }
  function start() {
    mains(); rails(); feedAd();
    var feed = document.getElementById('postsFeed');
    if (K300 && feed && 'MutationObserver' in window) new MutationObserver(feedAd).observe(feed, { childList: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
</script>`;
}

export const ADSTERRA_CSS = `
  .ax-slot { margin: 18px auto; max-width: 100%; overflow: hidden; text-align: center; }
  .ax-label { font-size: 0.62rem; letter-spacing: 0.5px; text-transform: uppercase; color: #6b7280; margin-bottom: 4px; text-align: center; }
  .ax-main.ax-w728 .ax-box { min-height: 90px; }
  .ax-main.ax-w320 .ax-box { min-height: 50px; }
  .ax-feed { margin: 14px auto; }
  .ax-feed .ax-box { min-height: 250px; }
  .ax-rails, .ax-rail { display: none; }
  .ax-debug { margin-top: 2px; }
  @media (min-width: 1024px) {
    .ax-rails { display: block; position: relative; height: 0; }
    .ax-rail { display: block; position: absolute; top: 0; width: 160px; height: 600px; overflow: hidden; z-index: 5; }
    .ax-rail .ax-slot { margin: 0; }
    .ax-rail .ax-box { min-height: 600px; }
    .ax-rail-left { left: calc(16px - (100vw - 100%) / 2); }
    .ax-rail-right { right: calc(16px - (100vw - 100%) / 2); }
  }
  html[data-theme="light"] .ax-label { color: #5c5346; }
`;
