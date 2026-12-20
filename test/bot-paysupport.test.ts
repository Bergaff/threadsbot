import {describe,expect,it,vi} from "vitest";
import {Bot} from "../src/bot";
function fixture(language="ru"){
 const bot:any=new Bot({DB:{},TELEGRAM_TOKEN:"",ADMIN_IDS:"99"} as any), states=new Map<string,string>(), sent:any[]=[];
 const db:any={isBanned:async()=>false,getLang:async()=>language,state:async(id:number,key:string)=>states.get(`${id}:${key}`)||null,
  setState:async(id:number,key:string,value:string)=>{states.set(`${id}:${key}`,value)},clearState:async(id:number,key:string)=>{states.delete(`${id}:${key}`)},
  createTicket:vi.fn().mockResolvedValue(17),logEvent:vi.fn().mockResolvedValue(undefined)};
 bot.db=db;bot.tg={sendChatAction:async()=>{},sendMessage:async(...args:any[])=>{sent.push(args);return {message_id:1}}};
 const send=async(text:string,cid=42,reply=false)=>bot.update({message:{message_id:1,chat:{id:cid},from:{id:42,username:"reader"},text,...(reply?{reply_to_message:{from:{is_bot:true}}}:{})}});
 return {send,db,states,sent};
}
describe("платёжная поддержка",()=>{
 it("принимает вопрос в личном чате, не требует данных карты и создаёт отдельную заявку",async()=>{
  const f=fixture();await f.send("/paysupport");expect(f.sent[0][1]).toContain("Не отправляйте данные карты");
  await f.send("Не вижу оплату");expect(f.db.createTicket).toHaveBeenCalledWith(42,"reader","Не вижу оплату","payment");
  expect(f.sent.some(x=>x[0]===42&&x[1].includes("#17"))).toBe(true);expect(f.states.size).toBe(0);
 });
 it("работает с английским и fallback и не создаёт заявку в общем чате",async()=>{
  for(const language of ["en","de"]){const f=fixture(language);await f.send("/paysupport",-100);expect(f.sent[0][1]).toContain("private chat");expect(f.states.size).toBe(0);}
  const f=fixture("en");await f.send("/paysupport");await f.send("payment issue",-100);
  expect(f.db.createTicket).not.toHaveBeenCalled();expect(f.states.size).toBe(1);
  await f.send("payment issue");expect(f.sent.some(x=>x[1].includes("Support will reply"))).toBe(true);
 });
 it("ответ на сообщение бота не принимается за запрос комментариев",async()=>{
  const f=fixture();await f.send("/paysupport");
  await f.send("Не прошла оплата",42,true);expect(f.db.createTicket).toHaveBeenCalledOnce();
 });
 it("разрешает перейти к платёжной поддержке из другого режима ожидания и не теряет запрос при ошибке D1",async()=>{
  const f=fixture();f.states.set("42:waiting_support","question");await f.send("/paysupport");expect(f.states.get("42:waiting_support")).toBe("payment");
  f.db.createTicket.mockRejectedValueOnce(new Error("D1"));await expect(f.send("Текст обращения")).rejects.toThrow("D1");
  expect(f.states.get("42:waiting_support")).toBe("payment");
 });
});
