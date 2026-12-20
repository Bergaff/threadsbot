import {describe,expect,it} from "vitest";
import {publicPostsCsv,publicPostsHtml,type PublicExportPost} from "../src/commerceExport";
const post:PublicExportPost={author:"@тест",postId:"a123",publishedAtUtc:"2026-12-20T23:50:00Z",text:'=cmd,"quoted"\n<script>alert(1)</script>',url:"https://www.threads.net/@test/post/a123",likes:3};
describe("форматирование публичного снимка",()=>{
  it("CSV содержит BOM, стандартные поля, экранированные кавычки и защиту от формул",()=>{
    const csv=publicPostsCsv([post,{...post,text:" \t+SUM(1,2)",author:"@evil",url:"javascript:alert(1)"}]);
    expect(csv.startsWith("\uFEFFauthor,post_id,published_at_utc,text,url,likes,replies,reposts,quotes\r\n")).toBe(true);
    expect(csv).toContain('"\'=cmd,""quoted""');
    expect(csv).toContain('"\' \t+SUM(1,2)"');
    expect(csv).toContain('"\'@evil"');
    expect(csv).not.toContain("javascript:");
    expect(csv).toContain("2026-12-20T23:50:00.000Z");
  });
  it("HTML не выполняет разметку или опасные URL и поддерживает русский и английский",()=>{
    const ru=publicPostsHtml([post,{...post,author:'<img src=x onerror=alert(1)>',url:'https://threads.net.evil.test/x'}],"ru");
    expect(ru).not.toContain("<script>");expect(ru).not.toContain("<img");
    expect(ru).toContain("&lt;script&gt;");expect(ru).toContain('href="https://www.threads.net/');
    expect(ru).not.toContain("threads.net.evil.test");expect(ru).toContain('lang="ru"');
    expect(publicPostsHtml([],"en")).toContain('lang="en"');
  });
});
