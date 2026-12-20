import { beforeEach, describe, expect, it, vi } from "vitest";
const mocked=vi.hoisted(()=>({fetchCommentsByCode:vi.fn(),fetchComments:vi.fn()}));
vi.mock("../src/threads",async(orig)=>({...await orig<any>(),...mocked,logSystem:async()=>{}}));
import { Bot } from "../src/bot";
import { commentToken } from "../src/commentCache";
const replies=Array.from({length:7},(_,i)=>({author:`@a${i}`,text:`reply${i}`}));
const msg:any={from:{id:42},chat:{id:42},text:"1",reply_to_message:{text:"1. @zuck"}};
function fixture(withCode=true) {
  const records=new Map<string,{data:any;at:number}>(), sent:string[]=[], buttons:any[]=[];
  const db:any={
    cacheStale:async(key:string,mode:string,max:number)=>{const x=records.get(`${mode}|${key}`);return x&&Date.now()-x.at<max?{data:x.data,ageMs:Date.now()-x.at,cachedAt:new Date(x.at).toISOString()}:null;},
    cache:async()=>null,setCache:async(key:string,mode:string,data:any)=>{records.set(`${mode}|${key}`,{data,at:Date.now()});},
    setCommentCache:async(key:string,data:any)=>{records.set(`comments_v2|${key}`,{data,at:Date.now()});},
    deleteCache:async(key:string,mode:string)=>{records.delete(`${mode}|${key}`)},invalidateAuthorCommentCopies:async()=>{},
    rateLimit:async()=>null,clearState:async()=>{},logRequest:async()=>{},logEvent:async()=>{},hasSubscription:async()=>true,
  };
  const env:any={COMMENTS_CACHE_V2:"1",DB:{},TELEGRAM_TOKEN:"test",WEBHOOK_SECRET:"test"};
  const bot:any=new Bot(env);bot.db=db;bot.lang=async()=>"ru";bot.access=async()=>({ok:true});bot.acquireLock=async()=>true;bot.maintenanceStop=async()=>false;
  bot.shownPosts=async()=>[{id:withCode?"CODE123":"",text:"p",has_image:false,has_video:false,replies:"7"}];
  bot.tg={sendMessage:async(_:number,text:string)=>{sent.push(text);return{message_id:1}},deleteMessage:async()=>{},editMarkup:async()=>{}};
  bot.sendComments=async(_:number,list:any[])=>{sent.push(...list.map(x=>x.text));};
  bot.buttons=async(_:number,__text:string,kb:any)=>{buttons.push(kb);};
  return {bot,db,records,sent,buttons};
}
beforeEach(()=>{mocked.fetchCommentsByCode.mockReset();mocked.fetchComments.mockReset();});
describe("общий кеш комментариев сайта и бота",()=>{
  it("бот читает по тому же коду, кнопка не содержит ник и учитывает ограничение после открытия",async()=>{
    const f=fixture(), token=await commentToken("post","zuck","CODE123");
    f.records.set(`comments_v2|${token}`,{data:{kind:"complete",expected:7,comments:replies},at:Date.now()});
    await f.bot.replyComments(msg);expect(mocked.fetchCommentsByCode).not.toHaveBeenCalled();
    const callback=f.buttons[0].inline_keyboard[0][0].callback_data;
    expect(callback).toBe(`c2:${token}:1`);expect(callback.length).toBeLessThanOrEqual(64);expect(callback).not.toContain("zuck");
    const cb:any={data:callback,from:{id:42},message:{message_id:1,chat:{id:42}}};
    await f.bot.commentsPageV2(cb);expect(f.sent).toContain("reply5");
    f.records.set(`comments_v2|${token}`,{data:{kind:"invalid",invalidStatus:"access_restricted"},at:Date.now()});
    f.sent.length=0;await f.bot.commentsPageV2(cb);expect(f.sent.join(" ")).toContain("ограничены");expect(f.sent).not.toContain("reply5");
  });
  it("без кода используется отдельная короткая индексная копия на 3 минуты",async()=>{
    const f=fixture(false);mocked.fetchComments.mockResolvedValue({status:"ok",data:replies});
    await f.bot.replyComments(msg);const callback=f.buttons[0].inline_keyboard[0][0].callback_data;
    expect(callback).toMatch(/^cs:[A-Za-z0-9_-]{43}:0:1$/);expect(callback.length).toBeLessThanOrEqual(64);
    const cb:any={data:callback,from:{id:42},message:{message_id:1,chat:{id:42}}};
    await f.bot.commentsPageV2(cb);expect(f.sent).toContain("reply5");
    const author=await commentToken("author","zuck"),entry=f.records.get(`comments_bot_short|${author}:0`)!;entry.at-=181_000;
    f.sent.length=0;await f.bot.commentsPageV2(cb);expect(f.sent.join(" ")).toContain("expired");expect(f.sent).not.toContain("reply5");
  });
  it("старые индексные кнопки не выдают старый кеш при включённом V2",async()=>{
    const f=fixture();await f.bot.commentsPage({data:"cmt:zuck:0:1",from:{id:42},message:{chat:{id:42}}});
    expect(f.sent.join(" ")).toContain("устарела");
  });
});
