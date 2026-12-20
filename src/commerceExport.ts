/** Форматирование уже разрешённого публичного снимка. Не выполняет проверку доступа и не хранит файлы. */
export interface PublicExportPost {
  author:string;
  postId:string;
  publishedAtUtc:string | null;
  text:string;
  url:string;
  likes?:number | null;
  replies?:number | null;
  reposts?:number | null;
  quotes?:number | null;
}
function safeUrl(value:string):string {
  try {
    const u=new URL(value);
    if (u.protocol!=="https:" || u.username || u.password || u.port || !/^(?:www\.)?threads\.(?:net|com)$/i.test(u.hostname)) return "";
    return u.href;
  } catch { return ""; }
}
function timestamp(value:string | null):string {
  if (!value) return "";
  const t=Date.parse(value); return Number.isFinite(t) ? new Date(t).toISOString() : "";
}
function count(value:number | null | undefined):string {
  return typeof value === "number" && Number.isSafeInteger(value) && value>=0 ? String(value) : "";
}
/** Excel и другие таблицы могут воспринимать значение с пробелами или управляющими символами как формулу. */
function csvCell(value:string):string {
  const protectedValue = /^[\s\u0000-\u001f]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${protectedValue.replace(/"/g,'""')}"`;
}
function html(value:string):string {
  return value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
}
const columns = ["author","post_id","published_at_utc","text","url","likes","replies","reposts","quotes"] as const;
/** UTF-8 BOM позволяет табличным редакторам корректно открыть кириллицу. */
export function publicPostsCsv(posts:readonly PublicExportPost[]):string {
  const rows=posts.map(p=>[p.author,p.postId,timestamp(p.publishedAtUtc),p.text,safeUrl(p.url),count(p.likes),count(p.replies),count(p.reposts),count(p.quotes)].map(csvCell).join(","));
  return `\uFEFF${columns.join(",")}\r\n${rows.length ? rows.join("\r\n")+"\r\n" : ""}`;
}
export function publicPostsHtml(posts:readonly PublicExportPost[], locale:"ru"|"en"):string {
  const title=locale==="ru"?"Публичные публикации":"Public posts";
  const link=locale==="ru"?"Открыть публикацию":"Open post";
  const cards=posts.map(p=>{
    const date=timestamp(p.publishedAtUtc), url=safeUrl(p.url);
    return `<article><h2>${html(p.author)}</h2>${date?`<time datetime="${html(date)}">${html(date)}</time>`:""}<p>${html(p.text)}</p>${url?`<a href="${html(url)}" rel="noreferrer noopener">${link}</a>`:""}</article>`;
  }).join("\n");
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${title}</title><style>body{font:16px system-ui;max-width:52rem;margin:auto;padding:1rem}article{border-bottom:1px solid #bbb;padding:1rem 0}p{white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body><h1>${title}</h1>${cards}</body></html>`;
}
