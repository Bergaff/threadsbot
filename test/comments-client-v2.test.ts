// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { renderProfilePage } from "../src/web";
async function client(fetchMock:any) {
  const html=await renderProfilePage({COMMENTS_SINGLEFLIGHT:"1"} as any,"zuck",null,null,"ru").text();
  const start=html.indexOf("function escHtml("), end=html.indexOf("function toggleTheme()",start);
  expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start);
  document.body.innerHTML='<div id="comments-0" data-code="CODE123" data-replies="12" style="display:none"></div>';
  const api=new Function("document","fetch","setTimeout","currentUsername","currentLang",html.slice(start,end)+"; return {toggleComments,loadCommentsForPost,showMoreLocalComments};")(document,fetchMock,()=>0,"zuck","ru");
  return {api,box:document.getElementById("comments-0") as any};
}
async function flush(){for(let i=0;i<8;i++)await Promise.resolve();}
describe("клиент комментариев",()=>{
  it("двойное раскрытие во время загрузки не делает второй fetch; показать ещё локально",async()=>{
    let finish!: (x:any)=>void; const fetch=vi.fn(()=>new Promise(r=>{finish=r;})); const {api,box}=await client(fetch);
    api.toggleComments(0);api.toggleComments(0);api.toggleComments(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    finish({json:async()=>({ok:true,comments:Array.from({length:12},(_,i)=>({author:"a",text:`text${i}`}))})});
    await flush();expect(box.dataset.loaded).toBe("true");expect(box.innerHTML).toContain("text9");
    api.showMoreLocalComments(0);expect(box.innerHTML).toContain("text11");expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("временный сбой обновления сохраняет ответы, 404 очищает их",async()=>{
    const fetch=vi.fn().mockResolvedValueOnce({json:async()=>({ok:true,comments:[{author:"a",text:"saved"}]})})
      .mockResolvedValueOnce({json:async()=>({ok:false,status:"service_error"})})
      .mockResolvedValueOnce({json:async()=>({ok:false,status:"post_not_found"})});
    const {api,box}=await client(fetch);api.toggleComments(0);await flush();
    api.loadCommentsForPost("zuck",0,true);await flush();expect(box.textContent).toContain("saved");
    api.loadCommentsForPost("zuck",0,true);await flush();expect(box.textContent).not.toContain("saved");expect(box._allComments).toBeUndefined();
  });
});
