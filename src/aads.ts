import type { Env } from "./config";
import { rtbEnabled } from "./rtb";

function validId(value?: string): string {
  const id = String(value || "").trim();
  return /^[1-9]\d{0,11}$/.test(id) ? id : "";
}
/** У каждого места свой ID, чтобы не вставлять один и тот же блок дважды на странице. */
export function aadsConfig(env: Env) {
  const main = validId(env.AADS_MAIN);
  const leftRaw = validId(env.AADS_LEFT), rightRaw = validId(env.AADS_RIGHT);
  const left = leftRaw && leftRaw !== main ? leftRaw : "";
  const right = rightRaw && rightRaw !== main && rightRaw !== left ? rightRaw : "";
  return { main, left, right };
}
export function aadsId(env: Env): string { return aadsConfig(env).main; }
export function aadsEnabled(env: Env): boolean {
  const c = aadsConfig(env);
  return !rtbEnabled(env) && Boolean(c.main || c.left || c.right);
}
const label = (lang: string) => lang === "en" ? "Advertisement" : "Реклама";
export function aadsMainSlot(env: Env, lang: string, contact = ""): string {
  const id = aadsId(env);
  if (!aadsEnabled(env) || !id) return "";
  return `<div class="aads-slot"><div class="aads-label">${label(lang)}</div><div style="width:100%;margin:auto;position:relative"><iframe title="${label(lang)}" data-aa="${id}" src="https://acceptable.a-ads.com/${id}/?size=Adaptive" style="border:0;padding:0;width:70%;height:auto;overflow:hidden;display:block;margin:auto"></iframe></div></div>${contact}`;
}
/** Боковые рамки создаются только на широких экранах; при сужении удаляются. */
export function aadsRails(env: Env, lang: string, isPremium = false): string {
  if (isPremium || !aadsEnabled(env)) return "";
  const { left, right } = aadsConfig(env);
  if (!left && !right) return "";
  const rail = (side: string, id: string) => id ? `<aside class="aads-rail aads-rail-${side}" aria-label="${label(lang)}"><div class="aads-label">${label(lang)}</div><div class="aads-rail-frame" data-aads-rail="${id}"></div></aside>` : "";
  return `<div class="aads-rails">${rail("left", left)}${rail("right", right)}</div>
<script>(function(){
  var media = window.matchMedia('(min-width: 1024px)');
  function syncRails(){
    document.querySelectorAll('[data-aads-rail]').forEach(function(box){
      var iframe=box.querySelector('iframe');
      if (!media.matches) { if (iframe) iframe.remove(); return; }
      if (iframe) return;
      var id=box.getAttribute('data-aads-rail');
      if (!/^[1-9]\\d{0,11}$/.test(id || '')) return;
      iframe=document.createElement('iframe');
      iframe.title=${JSON.stringify(label(lang))};
      iframe.setAttribute('data-aa', id);
      iframe.style.cssText='border:0;padding:0;width:70%;height:auto;overflow:hidden;display:block;margin:auto';
      iframe.src='https://acceptable.a-ads.com/'+id+'/?size=Adaptive';
      box.appendChild(iframe);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncRails); else syncRails();
  if (media.addEventListener) media.addEventListener('change', syncRails); else if (media.addListener) media.addListener(syncRails);
})();</script>`;
}
export const AADS_CSS = `
  .aads-slot { margin: 18px 0; max-width: 100%; overflow: hidden; }
  .aads-label { color: #888; font-size: 0.7rem; text-align: center; }
  .aads-rails, .aads-rail { display: none; }
  @media (min-width: 1024px) {
    .aads-rails { display: block; position: relative; height: 0; }
    /* Лента ограничена 620px: баннеры остаются вне неё и не занимают место на мобильных. */
    .aads-rail { --rail-w: clamp(160px, calc((100vw - 620px) / 2 - 32px), 300px); display: block; position: fixed; top: 72px; width: var(--rail-w); max-height: calc(100vh - 80px); overflow: hidden; z-index: 5; }
    .aads-rail-left { left: 16px; }
    .aads-rail-right { right: 16px; }
  }
`;
