import {invoiceQrScript} from "../src/invoiceQrAsset";
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { renderProfilePage } from "../src/web";
import type { Env } from "../src/config";
afterEach(()=>{sessionStorage.removeItem("tv.checkout.v1")});

it("offers plans at 30 without another scrape and offers Mini on short profiles", async () => {
  const html = await renderProfilePage({STORE_ENABLED:"1",STORE_LIMITS:"1"} as Env,"mosseri",null,null,"ru").text();
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m=>m[1]);
  const store = scripts.find(s=>s.includes("window.shopOpen=async"))!;
  const client = scripts.find(s=>s.includes("function loadMorePosts()"))!;
  document.body.innerHTML = html.slice(html.indexOf('<div id="store-toolbar"'),html.indexOf('<script>',html.indexOf('<div id="store-toolbar"'))) +
    '<div id="loadMoreSection"><button id="loadMoreBtn"></button></div>';
  expect(document.querySelector("#store-toolbar")!.textContent).toContain("Тарифы");
  const modal = document.querySelector("dialog")!;
  modal.showModal = () => {modal.open=true};
  let count=22;
  const fetch=vi.fn(async (url:string)=>({json:async()=>url==="/store/api"
    ? {ok:true,active:["history","day","premium"],plans:[],stars:{},web:["history","day","premium"],count}
    : {ok:true,posts:Array(30).fill({}),historyAvailable:true}}));
  new Function("fetch",store)(fetch);
  const open=(window as any).shopOpen;
  try {
    await open("prices");
    expect(modal.textContent).toContain("150 постов любых авторов");
    expect(modal.textContent).toContain("49 ₽");
    count=31;
    const load=new Function("fetch","renderPostsClient","shopOpen",`
      var currentLang="ru",currentUsername="mosseri",currentProfile={},loadedPostCount=22,
          moreBusy=false,moreExhausted=false,historyAvailable=false;
      ${client.slice(client.indexOf("function setMoreButton("))}
      return loadMorePosts;`)(fetch,vi.fn(),open);
    load();
    await vi.waitFor(()=>expect(document.querySelector<HTMLElement>("#loadMoreBtn")!.innerText).toContain("Читать дальше"));
    load();
    await vi.waitFor(()=>expect(modal.textContent).toContain("29 ₽"));
    expect(fetch.mock.calls.filter(([url])=>url.startsWith("/api/profile/"))).toHaveLength(1);
  } finally {
    delete (window as any).shopOpen;
    delete (window as any).shopInit;
    document.body.replaceChildren();
  }
});

it.each(["ru","en"] as const)("shows card and Telegram prices before linking (%s)",async(lang)=>{
  const {storePanel}=await import("../src/storeUi");
  const html=storePanel("mosseri",lang);
  const [markup,js]=html.split("<script>");
  document.body.innerHTML=markup;
  const modal=document.querySelector("dialog")!;
  modal.showModal=()=>{modal.open=true};
  const items=["history","day","export","watch","premium"];
  const fetch=vi.fn(async()=>({json:async()=>({ok:true,active:items,web:items,plans:[],count:31,linked:false,
    stars:{history:20,day:30,export:35,watch:60,premium:90},rubQuotes:{history:10000,day:12900,watch:19900,premium:29900},webCurrency:lang==="ru"?"RUB":"EUR",startParameter:"test",invoiceUrl:"https://t.me/$test",expires:Date.now()+900000,order:"xshop_test"})}));
  new Function("fetch",js.split("</script>")[0])(fetch);
  try {
    await (window as any).shopOpen("prices");
    const buttons=Array.from(modal.querySelectorAll("button"));
    expect(modal.textContent).not.toMatch(/35 Stars|59 ₽|€1.49|CSV|HTML/)
    expect(modal.querySelectorAll('[data-plan]')).toHaveLength(4)
    if(lang==="ru")expect(modal.textContent).not.toContain("20 Stars")
    for(const price of (lang==="ru"?["29 ₽","49 ₽","99 ₽","149 ₽"]:["20 Stars","30 Stars","60 Stars","90 Stars"]))
      expect(buttons.some(b=>b.textContent?.endsWith(price))).toBe(true);
    modal.querySelector<HTMLButtonElement>('[data-plan="history"]')!.click();
    expect(modal.textContent).toContain("20 Stars");
    if(lang==="ru")expect(modal.querySelector(".store-currency-note")).toBeNull();
    if(lang==="en"){
      expect(modal.textContent).not.toMatch(/RUB|RollyPay|₽|€/);
      expect(modal.textContent).toContain("150 extra posts");
      expect(modal.textContent).toContain("72h");
    }
    new Function("window",invoiceQrScript)(window);
    modal.addEventListener("click",event=>{if(event.target instanceof HTMLAnchorElement)event.preventDefault()});
    modal.querySelector<HTMLButtonElement>('[data-stars="history"]')!.click();
    await vi.waitFor(()=>expect(modal.querySelector("a")?.href).toBe("https://t.me/$test"));
    expect(modal.querySelector("input")).toBeNull();
    modal.dispatchEvent(new Event('close'));delete (window as any).threadsInvoiceQR;
  } finally {
    sessionStorage.clear();
    delete (window as any).shopOpen;
    delete (window as any).shopInit;
    document.body.replaceChildren();
  }
});

it("resumes a pending invoice from prices and purchases without another buy",async()=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","ru").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const calls:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const {action,order}=JSON.parse(String(init.body));
   calls.push(action);
   return {json:async()=>({ok:true,sent:true,order,plans:[],subs:[],files:[],active:[],linked:true,
     orders:[{id:"xshop_test",product:"day",status:"pending",amount_minor:30,currency:"XTR"}]})};
 });
 new Function("fetch",js.split("</script>")[0])(fetch);
 try{
   for(const mode of ["prices","account"]){
     await (window as any).shopOpen(mode);
     const resume=Array.from(modal.querySelectorAll("button")).find(b=>b.textContent?.includes("Продолжить оплату"));
     expect(resume?.textContent).toContain("30 Stars");
     resume!.click();
     await vi.waitFor(()=>expect(modal.querySelector("a")?.href).toBe("https://t.me/threadsreaderbot"));
   }
   expect(calls.filter(a=>a==="checkout")).toHaveLength(2);
   expect(calls).not.toContain("buy");
 }finally{
   delete (window as any).shopOpen;
   delete (window as any).shopInit;
   document.body.replaceChildren();
 }
});

it.each(["ru","en"] as const)("hides internal profile errors and goes straight to checkout (%s)",async lang=>{
 const internal="This promise was created by a request that has since ended";
 const page=await renderProfilePage({} as Env,"author",null,internal,lang).text();
 expect(page).not.toContain(internal);
 expect(page).not.toContain("res.error");
 expect(page).toContain(lang==="ru"?"Попробуйте открыть другой профиль":"Try another profile");
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author",lang).split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const confirm=vi.fn(()=>false);
 const calls:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const {action}=JSON.parse(String(init.body));
   calls.push(action);
   if(action==="buy")throw Error(internal);
   return {json:async()=>({ok:true,plans:[],orders:[],active:["day"],linked:true,web:["day"],rubQuotes:{history:10000,day:12900,watch:19900,premium:29900},webCurrency:lang==="ru"?"RUB":"EUR",stars:{day:30}})};
 });
 new Function("fetch","confirm",js.split("</script>")[0])(fetch,confirm);
 try{
   await (window as any).shopOpen("prices");
   modal.querySelector<HTMLButtonElement>('[data-plan="day"]')!.click();
   for(const price of (lang==="ru"?["49 ₽","30 Stars"]:["30 Stars"])){
     Array.from(modal.querySelectorAll("button")).find(b=>b.textContent?.endsWith(price))!.click();
     await vi.waitFor(()=>expect(modal.textContent).toContain(lang==="ru"?"Ой, что-то пошло":"Oops, something went"));
   }
   expect(confirm).not.toHaveBeenCalled();
   expect(calls.filter(a=>a==="buy")).toHaveLength(lang==="ru"?2:1);
   expect(modal.textContent).not.toContain(internal);
 }finally{
   delete (window as any).shopOpen;
   delete (window as any).shopInit;
   document.body.replaceChildren();
 }
});

it.each(["en","ru"] as const)("keeps old foreign invoices out of %s prices and checks expiry before buying",async lang=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author",lang).split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const en=lang==="en", currency=en?"EUR":"RUB";
 const calls:any[]=[];
 let expired=false;
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const data=JSON.parse(String(init.body));
   calls.push(data);
   if(data.action==="checkout")return {json:async()=>expired?{ok:false,error:"expired_invoice"}:{ok:true,active:true}};
   if(data.action==="buy")return {json:async()=>({ok:true,sent:true})};
   return {json:async()=>({ok:true,plans:[],files:[],subs:[],active:["day","premium"],linked:true,
     web:["day","premium"],rubQuotes:{history:10000,day:12900,watch:19900,premium:29900},webCurrency:currency,stars:{day:30,premium:90},
     orders:["day","premium"].map(product=>({id:product,product,status:"pending",currency:en?"RUB":"EUR",amount_minor:en?4900:129}))})};
 });
 new Function("fetch",js.split("</script>")[0])(fetch);
 try{
   const open=(window as any).shopOpen;
   const click=()=>{
     modal.querySelector<HTMLButtonElement>('[data-plan="day"]')!.click();
     expect(modal.textContent).toContain("30 Stars");
     Array.from(modal.querySelectorAll("button")).find(b=>b.textContent?.endsWith(en?"30 Stars":"49 ₽"))!.click();
   };
   await open("prices");
   expect(modal.textContent).not.toMatch(en?/RUB|₽/:/€/);
   for(const price of [en?"30 Stars":"49 ₽",en?"90 Stars":"149 ₽"])expect(modal.textContent).toContain(price);
   click();
   await vi.waitFor(()=>expect(calls.some(c=>c.event==="blocked")).toBe(true));
   expect(calls.some(c=>c.action==="buy")).toBe(false);
   await open("account");
   expect(modal.textContent).toContain(en?"Previous card order":"€1.29");
   expired=true;
   await open("prices");
   click();
   await vi.waitFor(()=>expect(calls.find(c=>c.action==="buy")?.currency).toBe(en?"XTR":"RUB"));
   expect(calls.filter(c=>c.event==="click")).toHaveLength(2);
   if(en)expect(calls.find(c=>c.action==="buy")).toMatchObject({amountMinor:"30",method:"stars"});
 }finally{
   delete (window as any).shopOpen;
   delete (window as any).shopInit;
   document.body.replaceChildren();
 }
});

it("replaces repeated checkout errors with a single Stars suggestion",async()=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","ru").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const fetch=async(_:string,init:RequestInit)=>({json:async()=>JSON.parse(String(init.body)).action==="buy"
   ?{ok:false,error:"payment_failed"}:{ok:true,plans:[],active:["day"],web:["day"],rubQuotes:{history:10000,day:12900,watch:19900,premium:29900},webCurrency:"EUR",stars:{day:30}}});
 new Function("fetch",js.split("</script>")[0])(fetch);
 try{
   await (window as any).shopOpen("prices");
   modal.querySelector<HTMLButtonElement>('[data-plan="day"]')!.click();
   const card=Array.from(modal.querySelectorAll("button")).find(b=>b.textContent?.endsWith("49 ₽"))!;
   for(let i=0;i<3;i++){
     card.click();
     await vi.waitFor(()=>expect(card.disabled).toBe(false));
   }
   expect(modal.querySelectorAll('[role="alert"]')).toHaveLength(1);
   expect(modal.querySelector('[role="alert"]')?.textContent).toContain('Telegram Stars');
 }finally{document.body.replaceChildren();delete (window as any).shopOpen;delete (window as any).shopInit}
});

it("counts down to midnight, offers a day pass first and creates no order on plan selection",async()=>{
 vi.useFakeTimers();
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","ru").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const calls:string[]=[];
 const fetch=async(_:string,init:RequestInit)=>{
   calls.push(JSON.parse(String(init.body)).action);
   return {json:async()=>({ok:true,plans:[],orders:[],active:["day","premium"],web:["day","premium"],stars:{day:30,premium:90},rubQuotes:{history:10000,day:12900,watch:19900,premium:29900},webCurrency:"RUB"})};
 };
 new Function("fetch",js.split("</script>")[0])(fetch);
 try{
   await (window as any).shopOpen("comments",Date.now()+2000);
   expect(modal.textContent).toContain("00:00:02");
   expect(modal.querySelectorAll("[data-plan]")).toHaveLength(1);
   await vi.advanceTimersByTimeAsync(1000);
   expect(modal.textContent).toContain("00:00:01");
   await vi.advanceTimersByTimeAsync(1000);
   expect(modal.textContent).toContain("Лимит обновился");
   modal.querySelector<HTMLButtonElement>('[data-plan="day"]')!.click();
   expect(modal.textContent).toContain("30 Stars");
   expect(calls).not.toContain("buy");
 }finally{
   vi.useRealTimers();document.body.replaceChildren();delete (window as any).shopOpen;delete (window as any).shopInit;
 }
});

it("does not resume old card orders in English",async()=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","en").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const fetch=async()=>({json:async()=>({ok:true,active:["premium"],web:["premium"],plans:[],files:[],subs:[],stars:{premium:90},
    orders:[{product:"premium",status:"pending",currency:"RUB",amount_minor:29345,eur_cents:299,created_at:"2026-12-21T12:00:00Z"}]})});
 new Function("fetch",js.split("</script>")[0])(fetch);
 try{
   for(const mode of ["prices","account"]){
     await (window as any).shopOpen(mode);
     expect(modal.textContent).not.toMatch(/Resume payment|293[.,]45|29345|₽|€|RUB/);
     if(mode==="prices")expect(modal.textContent).toContain("90 Stars");
   }
 }finally{document.body.replaceChildren();delete (window as any).shopOpen;delete (window as any).shopInit}
});

it("shows the initial recovery code in the account and retries confirmation without losing it",async()=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","ru").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;modal.showModal=()=>{modal.open=true};
 const code="a".repeat(43);let confirms=0;const actions:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
  const data=JSON.parse(String(init.body));actions.push(data.action);
  if(data.action==='confirm_recovery'){confirms++;expect(data.code).toBe(code);if(confirms===1)throw Error('lost reply');}
  return {json:async()=>data.action==='init'?{ok:true,recovery:code}:{ok:true,active:[],web:[],stars:{},plans:[]}};
 });
 new Function('fetch',js.split('</script>')[0])(fetch);
 try{
  await (window as any).shopOpen('account');
  expect(modal.textContent).toContain(code);expect(actions).toEqual(['init']);
  const save=()=>Array.from(modal.querySelectorAll('button')).find(b=>b.textContent==='Я сохранил код')!;
  save().click();await vi.waitFor(()=>expect(modal.querySelector('[role=alert]')).not.toBeNull());
  expect(modal.textContent).toContain(code);
  save().click();await vi.waitFor(()=>expect(actions).toContain('status'));
  expect(modal.textContent).not.toContain(code);expect(confirms).toBe(2);
 }finally{document.body.replaceChildren();delete (window as any).shopOpen;delete (window as any).shopInit;}
});

it('offers explicit day renewal and sends the renewal flag',async()=>{
 const {storePanel}=await import('../src/storeUi');
 const [markup,js]=storePanel('author','ru').split('<script>');document.body.innerHTML=markup;
 const modal=document.querySelector('dialog')!;modal.showModal=()=>{modal.open=true};
 const calls:any[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
  const data=JSON.parse(String(init.body));calls.push(data);
  return {json:async()=>data.action==='buy'?{ok:true,sent:true,order:'xshop_renew'}:{ok:true,active:['day'],web:[],stars:{day:30},plans:[{product:'day',expires_at:new Date(Date.now()+86400000).toISOString()}],orders:[],linked:true}};
 });
 new Function('fetch',js.split('</script>')[0])(fetch);
 try{
  await (window as any).shopOpen('prices');
  const day=modal.querySelector<HTMLButtonElement>('[data-plan=day]')!;
  expect(day.textContent).toContain('Продлить');day.click();
  expect(modal.textContent).toContain('добавится к окончанию');
  modal.querySelector<HTMLButtonElement>('[data-stars=day]')!.click();
  await vi.waitFor(()=>expect(calls.find(x=>x.action==='buy')).toMatchObject({product:'day',renew:'1',method:'stars'}));
 }finally{document.body.replaceChildren();delete (window as any).shopOpen;delete (window as any).shopInit;}
});

it.each(['history','watch','premium'] as const)('offers explicit %s renewal without hiding its price',async(product)=>{
 const {storePanel}=await import('../src/storeUi');
 const [markup,js]=storePanel('author','ru').split('<script>');document.body.innerHTML=markup;
 const modal=document.querySelector('dialog')!;modal.showModal=()=>{modal.open=true};
 const calls:any[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
  const data=JSON.parse(String(init.body));calls.push(data);
  return {json:async()=>data.action==='buy'?{ok:true,sent:true,order:'xshop_renew'}:{ok:true,active:[product],web:[],stars:{[product]:90},plans:[{product,author_id:product==='watch'?'author':null,expires_at:new Date(Date.now()+86400000).toISOString()}],orders:[],linked:true}};
 });
 new Function('fetch',js.split('</script>')[0])(fetch);
 try{
  await (window as any).shopOpen('prices');
  const plan=modal.querySelector<HTMLButtonElement>(`[data-plan=${product}]`)!;
  expect(plan.textContent).toContain('Продлить');plan.click();
  modal.querySelector<HTMLButtonElement>(`[data-stars=${product}]`)!.click();
  await vi.waitFor(()=>expect(calls.find(x=>x.action==='buy')).toMatchObject({product,renew:'1',method:'stars'}));
 }finally{document.body.replaceChildren();delete (window as any).shopOpen;delete (window as any).shopInit;}
});

it("guides English watch checkout through linking, invoice and payment confirmation",async()=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","en").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 let linked=false, paid=false;
 const calls:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const {action}=JSON.parse(String(init.body)); calls.push(action);
   if(action==="link")return {json:async()=>({ok:true,startParameter:"test"})};
   if(action==="confirm"){linked=true;return {json:async()=>({ok:true})}}
   if(action==="buy")return {json:async()=>({ok:true,sent:true,order:"xshop_test"})};
   return {json:async()=>({ok:true,linked,plans:[],orders:paid?[{id:"xshop_test",status:"paid"}]:[],active:["watch"],stars:{watch:60},web:[]})};
 });
 new Function("fetch",js.split("</script>")[0])(fetch);
 const click=(text:string)=>Array.from(modal.querySelectorAll("button")).find(b=>b.textContent?.includes(text))!.click();
 try{
   await (window as any).shopOpen("prices");
   expect(modal.textContent).not.toContain("Connect Telegram");
   click("Telegram alerts");
   expect(modal.textContent).toContain("Continue to connect Telegram");
   expect(Array.from(modal.querySelectorAll("button")).some(b=>b.textContent==="My purchases")).toBe(false);
   click("Continue to connect Telegram");
   await vi.waitFor(()=>expect(modal.textContent).toContain("6-digit code"));
   expect(modal.querySelector("details")?.textContent).toContain("Get a new link");
   modal.querySelector<HTMLInputElement>("input")!.value="123456";
   click("Confirm code");
   await vi.waitFor(()=>expect(modal.querySelector('[data-stars="watch"]')?.textContent).toContain("Pay with Telegram Stars"));
   expect(calls).not.toContain("buy");
   click("Pay with Telegram Stars");
   await vi.waitFor(()=>expect(modal.textContent).toContain("Open Telegram invoice"));
   expect(modal.textContent).toContain("Return to this tab");
   expect(Array.from(modal.querySelectorAll("button")).some(b=>b.textContent==="My purchases")).toBe(false);
   paid=true; click("Check payment");
   await vi.waitFor(()=>expect(modal.textContent).toContain("Paid. Preparing your purchase."));
   expect(calls.filter(c=>c==="buy")).toHaveLength(1);
 }finally{sessionStorage.clear();delete (window as any).shopOpen;delete (window as any).shopInit;document.body.replaceChildren()}
});

it.each(["ru","en"])("links Telegram and starts a trial without billing (%s)",async lang=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author",lang).split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 const actions:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const data=JSON.parse(String(init.body));actions.push(data.action);
   return {json:async()=>({ok:true,active:["watch"],trialEnabled:true,linked:false,plans:[],orders:[],stars:{watch:60},web:["watch"],startParameter:"test",expiresAt:new Date(Date.now()+259200000).toISOString()})};
 });
 new Function("fetch",js.split("</script>")[0])(fetch);
 const click=(text:string)=>Array.from(modal.querySelectorAll("button")).find(b=>b.textContent?.includes(text))!.click();
 try{
   await (window as any).shopOpen("watch");
   click(lang==="ru"?"Попробовать бесплатно":"Try 3 days free");
   await vi.waitFor(()=>expect(modal.querySelector("input")).not.toBeNull());
   expect(modal.textContent).not.toContain("Pay with Telegram Stars");
   modal.querySelector<HTMLInputElement>("input")!.value="123456";
   click(lang==="ru"?"Подтвердить код":"Confirm code");
   await vi.waitFor(()=>expect(modal.textContent).toContain("/tracks"));
   expect(actions.filter(a=>a!=="metric")).toEqual(["init","status","link","confirm","trial"]);
 }finally{sessionStorage.clear();delete (window as any).shopOpen;delete (window as any).shopInit;document.body.replaceChildren()}
});

it.each(["mobile","desktop","fallback","expired"])("opens a Stars invoice on %s and checks on focus",async device=>{
 const agent=vi.spyOn(window.navigator,"userAgent","get").mockReturnValue(device==="mobile"?"Mozilla/5.0 (iPhone)":"Mozilla/5.0 (Windows NT 10.0)");
 new Function("window",invoiceQrScript)(window);
 if(device==="fallback")(window as any).threadsInvoiceQR=()=>{throw Error("QR unavailable")};
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","en").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 let opens=0,checks=0;
 modal.addEventListener("click",e=>{if(e.target instanceof HTMLAnchorElement){e.preventDefault();opens++}});
 const calls:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const data=JSON.parse(String(init.body));calls.push(data.action);
   if(data.action==="init")return {json:async()=>({ok:true,recovery:"a".repeat(43)})};
   if(data.action==="buy")return {json:async()=>({ok:true,order:"xshop_direct",invoiceUrl:"https://t.me/invoice/slug",expires:Date.now()+900000,serverNow:Date.now()+(device==="expired"?910000:0)})};
   if(data.action==="payment_status"){
     expect(data.order).toBe("xshop_direct");checks++;
     return {json:async()=>({ok:true,status:device==="expired"?"expired":"paid"})};
   }
   return {json:async()=>({ok:true,plans:[],orders:[],linked:false,active:["day"],stars:{day:30}})};
 });
 new Function("fetch",js.split("</script>")[0])(fetch);
 try{
   await (window as any).shopOpen("prices");
   modal.querySelector<HTMLButtonElement>('[data-plan="day"]')!.click();
   modal.querySelector<HTMLButtonElement>('[data-stars="day"]')!.click();
   if(device==="expired"){
     await vi.waitFor(()=>expect(modal.textContent).toContain("Invoice closed"));
     expect(opens).toBe(0);
     expect(modal.querySelector("img,a,[role=timer]")).toBeNull();
     expect(checks).toBe(1);
     return;
   }
   await vi.waitFor(()=>expect(modal.querySelector('[role=timer]')).not.toBeNull());
   expect(opens).toBe(device==="mobile"?1:0);
   if(device==="desktop"){
     const img=modal.querySelector("img")!;
     expect(img.src).toBe((window as any).threadsInvoiceQR("https://t.me/invoice/slug"));
     expect(img.src).toMatch(/^data:image\/svg/);
   }else expect(modal.querySelector('img')).toBeNull();
   expect(modal.querySelector("a")?.href).toBe("https://t.me/invoice/slug");
   expect(calls).not.toContain("link");
   window.dispatchEvent(new Event('focus'));
   await vi.waitFor(()=>expect(modal.textContent).toContain("Paid."));
   expect(modal.querySelector('img')).toBeNull();
   expect(modal.querySelector('a')).toBeNull();
   expect(modal.querySelector('[role=timer]')).toBeNull();
   modal.dispatchEvent(new Event('close'));
   window.dispatchEvent(new Event('focus'));
   expect(checks).toBe(1);
 }finally{agent.mockRestore();delete (window as any).threadsInvoiceQR;modal.dispatchEvent(new Event('close'));delete (window as any).shopOpen;delete (window as any).shopInit;document.body.replaceChildren()}
});

it.each(["ru","pt-BR"])("uses a single mobile checkout step, resumes and restores a paid reader (%s)",async locale=>{
 const ua=vi.spyOn(window.navigator,"userAgent","get").mockReturnValue("Mozilla/5.0 (Android Mobile)");
 const language=vi.spyOn(window.navigator,"language","get").mockReturnValue(locale);
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author",locale==="ru"?"ru":"en").split("<script>");
 document.body.innerHTML=markup;
 const modal=document.querySelector("dialog")!;
 modal.showModal=()=>{modal.open=true};
 modal.close=()=>{modal.open=false;modal.dispatchEvent(new Event('close'))};
 modal.addEventListener("click",e=>{if(e.target instanceof HTMLAnchorElement)e.preventDefault()});
 const events:any[]=[];
 const order={id:"xshop_1",product:"history",currency:"XTR",amount_minor:20,status:"pending"};
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const data=JSON.parse(String(init.body));events.push(data);
   return {json:async()=>data.action==="buy"||data.action==="checkout"?
     {ok:true,order:order.id,invoiceUrl:"https://t.me/$private",expires:Date.now()+900000}:
     data.action==="payment_status"?{ok:true,status:order.status,product:order.product,currency:order.currency}:
     {ok:true,active:["history","day"],plans:[],web:locale==="ru"?["history"]:[],stars:{history:20},orders:events.some(e=>e.action==="buy")?[order]:[]}};
 });
 const w=window as any;w.tvReadPosition=()=>({y:120,posts:45,mode:"history",thread:"ABC"});
 w.tvAfterPay=vi.fn();
 try{
   new Function("fetch",js.split("</script>")[0])(fetch);
   await w.shopOpen("history");
   expect(modal.querySelector('[data-plan]')).toBeNull();
   expect(modal.textContent).toContain(locale==="ru"?"29 ₽":"Pagar no Telegram");
   if(locale!=="ru")expect(modal.textContent).not.toContain("₽");
   modal.querySelector<HTMLButtonElement>('[data-stars="history"]')!.click();
   await vi.waitFor(()=>expect(modal.querySelector("a")).not.toBeNull());
   modal.close();
   const dock=document.getElementById("checkout-dock")!;
   expect(dock.hidden).toBe(false);
   expect(sessionStorage.getItem("tv.checkout.v1")).not.toContain("$private");
   dock.querySelector<HTMLButtonElement>("[data-resume]")!.click();
   await vi.waitFor(()=>expect(events.filter(e=>e.action==="checkout")).toHaveLength(1));
   expect(events.filter(e=>e.action==="buy")).toHaveLength(1);
   window.dispatchEvent(new Event("blur"));
   order.status="fulfilled";window.dispatchEvent(new Event("focus"));
   await vi.waitFor(()=>expect(w.tvAfterPay).toHaveBeenCalledWith(expect.objectContaining({y:120,posts:45,thread:"ABC",mode:"history"})),{timeout:2200});
   expect(events.some(e=>e.event==="back")).toBe(true);
   expect(sessionStorage.getItem("tv.checkout.v1")).toBeNull();
 }finally{ua.mockRestore();language.mockRestore();modal.close();delete w.tvReadPosition;delete w.tvAfterPay;document.body.replaceChildren()}
});

it("restores the original comment after a RUB checkout page reload without a second purchase",async()=>{
 const {storePanel}=await import("../src/storeUi");
 const [markup,js]=storePanel("author","ru").split("<script>");
 const html=await renderProfilePage({STORE_ENABLED:"1",STORE_LIMITS:"1"} as Env,"author",null,null,"ru").text();
 const client=html.slice(html.indexOf("window.tvReadPosition=function"),html.indexOf("function loadMorePosts()"));
 document.body.innerHTML=markup+'<div id="postsFeed"><article class="post-card"><div class="comments-box" id="comments-13" data-code="abc"></div></article></div>';
 const more=vi.fn(),toggle=vi.fn(),w=window as any;
 const actions:string[]=[];
 const fetch=vi.fn(async(_:string,init:RequestInit)=>{
   const data=JSON.parse(String(init.body));actions.push(data.action);
   return {json:async()=>({ok:true,status:"fulfilled",product:"day",currency:"RUB"})};
 });
 try{
   new Function("window","document","more","toggleComments","var currentUsername='author',currentLang='ru',historyAvailable=true,moreExhausted=false,loadedPostCount=30;var loadMorePosts=async()=>{loadedPostCount+=15;more()};"+client)(window,document,more,toggle);
   sessionStorage.setItem("tv.checkout.v1",JSON.stringify({author:"author",order:"shop_one",p:"day",currency:"RUB",label:"Day",mode:"comments",thread:"abc",posts:45,y:500,start:Date.now(),departed:true}));
   new Function("fetch",js.split("</script>")[0])(fetch);
   await vi.waitFor(()=>expect(toggle).toHaveBeenCalledWith(13));
   expect(more).toHaveBeenCalledTimes(1);
   expect(actions).toContain("payment_status");
   expect(actions).not.toContain("buy");
   expect(sessionStorage.getItem("tv.checkout.v1")).toBeNull();
 }finally{delete w.tvReadPosition;delete w.tvAfterPay;document.body.replaceChildren()}
});
