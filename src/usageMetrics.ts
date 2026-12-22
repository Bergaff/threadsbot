export type UsagePeriod={visitors:number;searches:number;threads:number;comments:number;more:number;pairs:number};
export type UsageReport={since:string|null;day:UsagePeriod;week:UsagePeriod};
const zero=():UsagePeriod=>({visitors:0,searches:0,threads:0,comments:0,more:0,pairs:0});
export async function usageReport(db:D1Database,now=Date.now()):Promise<UsageReport|null>{
 try {
  const since=(await db.prepare("SELECT MIN(timestamp) AS first FROM user_events WHERE event_type='web_usage_visit' AND timestamp>=?")
   .bind(new Date(now-7*86400000).toISOString()).first<{first:string|null}>())?.first || null;
  if(!since)return {since:null,day:zero(),week:zero()};
  async function period(ms:number):Promise<UsagePeriod>{
   const cutoff=new Date(now-ms).toISOString();
   const visits=await db.prepare("SELECT COUNT(DISTINCT event_data) n FROM user_events WHERE event_type='web_usage_visit' AND timestamp>=? AND timestamp<=?").bind(cutoff,new Date(now).toISOString()).first<{n:number}>();
   const r=await db.prepare(`SELECT
    sum(CASE WHEN json_extract(event_data,'$.k')='search' THEN 1 ELSE 0 END) searches,
    sum(CASE WHEN json_extract(event_data,'$.k')='thread' THEN 1 ELSE 0 END) threads,
    sum(CASE WHEN json_extract(event_data,'$.k')='comments' THEN CAST(json_extract(event_data,'$.n') AS INTEGER) ELSE 0 END) comments,
    sum(CASE WHEN json_extract(event_data,'$.k')='more' THEN 1 ELSE 0 END) more,
    count(DISTINCT CASE WHEN json_extract(event_data,'$.k')='more' THEN json_extract(event_data,'$.v')||':'||json_extract(event_data,'$.p') END) pairs
    FROM user_events WHERE event_type='web_usage' AND timestamp>=? AND timestamp<=? AND json_valid(event_data)`)
    .bind(cutoff,new Date(now).toISOString()).first<Omit<UsagePeriod,'visitors'>>();
   return {visitors:Number(visits?.n||0),searches:Number(r?.searches||0),threads:Number(r?.threads||0),comments:Number(r?.comments||0),more:Number(r?.more||0),pairs:Number(r?.pairs||0)};
  }
  const [day,week]=await Promise.all([period(86400000),period(7*86400000)]);
  return {since,day,week};
 } catch {return null;}
}
export function renderUsageReport(report:UsageReport|null):string {
 if(!report)return '<section class="admin-card"><div class="admin-card-title">Использование сайта</div>Статистика временно недоступна.</section>';
 if(!report.since)return '<section class="admin-card"><div class="admin-card-title">Использование сайта</div>Данные начнут поступать после обновления.</section>';
 const avg=(n:number,d:number)=>d?(n/d).toFixed(2).replace('.',','):'—';
 const row=(label:string,fn:(p:UsagePeriod)=>string)=>`<tr><td>${label}</td><td>${fn(report.day)}</td><td>${fn(report.week)}</td></tr>`;
 return `<section class="admin-card"><div class="admin-card-title">Использование сайта: среднее</div>
 <div style="overflow-x:auto"><table class="accounts-table"><thead><tr><th>Показатель</th><th>24 часа</th><th>7 дней</th></tr></thead><tbody>
 ${row('Поиски на посетителя',p=>avg(p.searches,p.visitors))}
 ${row('Открытия веток на посетителя',p=>avg(p.threads,p.visitors))}
 ${row('Показанные комментарии на посетителя',p=>avg(p.comments,p.visitors))}
 ${row('«Читать дальше» на посетителя и профиль',p=>avg(p.more,p.pairs))}
 ${row('Посетителей (приблизительно)',p=>String(p.visitors))}
 </tbody></table></div><div class="truth-note">Данные собираются после обновления. Посетитель определяется приблизительно по техническим данным; идентификатор меняется каждые 7 дней, поэтому на границе периодов посетитель может учитываться дважды. Первые 24 часа и 7 дней статистика неполная. Поиски — отправка формы на главной или в профиле; ветки — открытия, включая повторные; комментарии — показанные строки, включая повторы. «Читать дальше» — нажатия на одну пару посетитель/профиль среди тех, кто нажал. Боты и администратор исключаются по имеющейся проверке; блокировщики и страницы из старого кеша могут скрыть действия.</div></section>`;
}
