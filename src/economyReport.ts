import type {ScrapeBucket} from "./db";

export type Counts=Pick<ScrapeBucket,"total"|"ok"|"failed"|"notFound"|"manual"|"budget"|"restricted"|"incomplete">;
export function failureLevel(b:Pick<Counts,"total"|"failed">){
  if(!b.total)return "skip";
  return b.failed*100>b.total*10?"fail":b.failed*100>b.total*3?"warn":"ok";
}
export function outcomeText(b:Counts){
  const n=b.total?(100*b.failed/b.total).toFixed(2).replace(".",","):"0";
  return [`успешно ${b.ok} из ${b.total}`,b.manual&&`ответов с ручным режимом ${b.manual}`,
    b.budget&&`лимит ${b.budget}`,b.notFound&&`не найдено ${b.notFound}`,
    b.restricted&&`доступ ограничен ${b.restricted}`,b.incomplete&&`неполные данные ${b.incomplete}`,
    `технических сбоев ${b.failed} (${n}%)`].filter(Boolean).join(", ");
}

// All steps belong to the same page. One person may have multiple attempts.
// Do not infer a departure just from a missing click or a periodic snapshot.
export async function manualStats(db:D1Database,since:number){
  return db.prepare(`WITH prompts AS (
    SELECT visitor,posts,depth,state,events,instr(events,'"manual"') prompt,
           instr(events,'"load"') clicked
    FROM behavior_pages WHERE started>=? AND author!='' AND
      (instr(events,'"manual"')>0 OR instr(events,'"background_manual"')>0)
  ), steps AS (
    SELECT *,clicked>prompt tapped,
      clicked>prompt AND posts>0 AND state IN ('cache','http','browser') delivered,
      events LIKE '%"away"]]' AND posts=0 away
    FROM prompts WHERE prompt>0
  )
  SELECT (SELECT count(*) FROM prompts WHERE prompt=0) background,count(*) prompts,count(distinct visitor) people,
    count(case when tapped then 1 end) clicks,
    count(distinct case when tapped then visitor end) clickers,
    count(case when delivered then 1 end) loaded,
    count(case when delivered AND depth>0 then 1 end) seen,
    count(distinct case when delivered AND depth>0 then visitor end) readers,
    count(case when away then 1 end) exits,
    count(case when away AND NOT tapped then 1 end) skipped,
    count(case when away AND tapped then 1 end) afterClick,
    count(case when tapped AND state='budget' then 1 end) blocked,
    count(case when tapped AND state='loading' AND away then 1 end) abandoned,
    count(case when tapped AND state='loading' AND NOT away then 1 end) pending,
    count(case when tapped AND state='private' then 1 end) restricted,
    count(case when tapped AND state='missing' then 1 end) missing,
    count(case when tapped AND state='busy' then 1 end) busy,
    count(case when tapped AND state='throttled' then 1 end) throttled,
    count(case when tapped AND (state='empty' OR (state IN ('http','browser','cache') AND posts=0)) then 1 end) empty,
    count(case when tapped AND state='network' then 1 end) network,
    count(case when tapped AND state='error' then 1 end) failed
    FROM steps`).bind(since).first<Record<string,number>>();
}

export function economyText(m:Record<string,number>|null,usage?:Array<{purpose:string;seconds:number;launches:number}>|null){
  if(!m)return "Нет данных о действиях на сайте.";
  const background=`Фоновых обновлений без кнопки · ${m.background||0}.`;
  if(!m.prompts)return "В отслеживаемых просмотрах кнопка загрузки не появлялась. "+background;
  const profile=usage?.find(x=>x.purpose==="profile"&&x.launches>0&&x.seconds>0);
  const rate=(100*m.clicks/m.prompts).toFixed(1).replace(".",",");
  const lines=[
    background,
    `Посетители · получили кнопку ${m.people}, нажали ${m.clickers}, увидели посты ${m.readers}.`,
    `Страницы · предложено ${m.prompts}, нажали ${m.clicks} (${rate}%), загрузились посты ${m.loaded}, просмотрены ${m.seen}. После клика достигли лимита ${m.blocked}.`,
    `Закрыли или свернули без постов ${m.exits} · до клика ${m.skipped}, после ${m.afterClick}.`
  ];
  const reasons:[string,number][]=[
    ["свернули или закрыли при ожидании",m.abandoned],["нет итогового ответа",m.pending],
    ["закрытый профиль",m.restricted],["не найден",m.missing],["нет постов",m.empty],
    ["браузер занят",m.busy],["частые запросы",m.throttled],["сеть или обработка ответа",m.network],["ошибка сервиса",m.failed]
  ];
  const details=reasons.filter(([,n])=>n>0).map(([label,n])=>label+" "+n);
  if(details.length)lines.push("После клика · "+details.join(", ")+".");
  if(profile){
    const average=profile.seconds/profile.launches;
    lines.push(`Возможная экономия ≈ ${(m.skipped*average/60).toFixed(1).replace(".",",")} мин, если бы на каждую страницу без клика пришлась одна сессия профиля (в среднем ${average.toFixed(1)} с).`);
  }else lines.push("Недостаточно данных о длительности сессий для оценки экономии.");
  return lines.join("\n");
}
