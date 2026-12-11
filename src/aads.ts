import type { Env } from "./config";
import { rtbEnabled } from "./rtb";

/** Один адаптивный блок на странице. РСЯ имеет приоритет, если её включат снова. */
export function aadsId(env: Env): string {
  const id = String(env.AADS_MAIN || "").trim();
  return /^[1-9]\d{0,11}$/.test(id) ? id : "";
}
export function aadsEnabled(env: Env): boolean {
  return !rtbEnabled(env) && Boolean(aadsId(env));
}
export function aadsMainSlot(env: Env, lang: string, contact = ""): string {
  if (!aadsEnabled(env)) return "";
  const id = aadsId(env);
  const label = lang === "en" ? "Advertisement" : "Реклама";
  // Код поставщика: отдельный iframe на внешнем домене; размеры как в предоставленном коде.
  return `<div class="aads-slot"><div class="aads-label">${label}</div><div style="width:100%;margin:auto;position:relative"><iframe title="${label}" data-aa="${id}" src="https://acceptable.a-ads.com/${id}/?size=Adaptive" style="border:0;padding:0;width:70%;height:auto;overflow:hidden;display:block;margin:auto"></iframe></div></div>${contact}`;
}
export const AADS_CSS = `
  .aads-slot { margin: 18px 0; max-width: 100%; overflow: hidden; }
  .aads-label { color: #888; font-size: 0.7rem; text-align: center; }
`;
