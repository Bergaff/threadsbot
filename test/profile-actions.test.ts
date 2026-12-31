// @vitest-environment happy-dom
import {it,expect,vi,afterEach} from "vitest";
import {Bot} from "../src/bot";
import {renderProfilePage} from "../src/web";

afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks()});

it.each(["subscribe","sub_zuck","sub_a.b"])("opens Stars plans for /start %s",async payload=>{
  const bot=new Bot({} as any) as any;
  const buttons=vi.spyOn(bot,"buttons").mockResolvedValue(undefined);
  bot.db={hasLang:async()=>false,setLang:vi.fn(),getLang:async()=>"ru",subscription:async()=>null};
  bot.tg={sendMessage:vi.fn()};
  await bot.start({from:{id:5},chat:{id:5},text:"/start "+payload});
  expect(buttons).toHaveBeenCalledOnce();
  expect(JSON.stringify(buttons.mock.calls[0])).toContain("sub:stars:");
  expect(bot.tg.sendMessage).not.toHaveBeenCalled();
});
it("routes profile and tracking links with dotted names separately from subscriptions",async()=>{
  const html=await renderProfilePage({BOT_USERNAME:"threadsreaderbot"} as any,"a.b_c",null,null,"ru").text();
  expect(html).toContain("?start=subscribe");
  const bot=new Bot({} as any) as any;
  bot.db={hasLang:async()=>true};
  for(const [prefix,fn] of [["view","username"],["track","track"]]){
    const spy=vi.spyOn(bot,fn).mockResolvedValue(undefined);
    const payload=prefix+"_a-b_c";
    expect(html).toContain("?start="+payload);
    await bot.start({from:{id:5},chat:{id:5},text:"/start "+payload});
    expect(spy).toHaveBeenCalledWith(expect.anything(),"a.b_c");
  }
});

async function loadShare(nav:unknown){
  const html=await renderProfilePage({} as any,"a.b_c",null,null,"en").text();
  document.body.innerHTML=html.slice(html.indexOf('<button class="btn-sharp" type="button" id="shareProfileBtn"'),html.indexOf('id="postsFeed"'));
  const code=html.slice(html.indexOf("function profileShareUrl()"),html.indexOf("function copyPostLink"));
  return new Function("navigator","currentUsername","currentLang",code+";return shareProfile")(nav,"a.b_c","en");
}
it("uses native sharing even on a desktop without exposing page query parameters",async()=>{
  const share=vi.fn().mockResolvedValue(undefined);
  await (await loadShare({share}))();
  expect(share).toHaveBeenCalledWith(expect.objectContaining({url:window.location.origin+"/@a.b_c?lang=en&utm_source=share"}));
  expect(document.querySelector<HTMLElement>("#profileSharePanel")!.hidden).toBe(true);
});
it("leaves a selectable URL when native sharing and copying are denied",async()=>{
  await (await loadShare({share:()=>{throw Error("blocked")}}))();
  expect(document.querySelector<HTMLElement>("#profileSharePanel")!.hidden).toBe(false);
  expect(document.querySelector<HTMLInputElement>("#profileShareLink")!.value).toContain("/@a.b_c?lang=en&utm_source=share");
});
it("copies if supported and gives visible feedback",async()=>{
  const writeText=vi.fn().mockResolvedValue(undefined);
  await (await loadShare({clipboard:{writeText}}))();
  expect(writeText).toHaveBeenCalledOnce();
  expect(document.querySelector("#profileShareStatus")!.textContent).toContain("Link copied");
});
