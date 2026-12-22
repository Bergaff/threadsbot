import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
const source=`import {trackUsage,trackUsageVisit} from './src/analytics';
import {usageReport,renderUsageReport} from './src/usageMetrics';
export default {async fetch(req,env){
 const req1=new Request('https://x.test/',{headers:{'user-agent':'Mozilla/5.0 Chrome/128','cf-connecting-ip':'192.0.2.1'}}),req2=new Request('https://x.test/',{headers:{'user-agent':'Mozilla/5.0 Chrome/128','cf-connecting-ip':'192.0.2.2'}});
 await trackUsageVisit(env,req1);await trackUsageVisit(env,req1);await trackUsageVisit(env,req2);
 for(let i=0;i<3;i++)await trackUsage(env,req1,{kind:'search'});
 await trackUsage(env,req1,{kind:'thread'});await trackUsage(env,req2,{kind:'thread'});
 await trackUsage(env,req1,{kind:'comments',count:10});await trackUsage(env,req2,{kind:'comments',count:3});
 await trackUsage(env,req1,{kind:'more',author:'secretAuthor'});await trackUsage(env,req1,{kind:'more',author:'secretAuthor'});await trackUsage(env,req2,{kind:'more',author:'otherAuthor'});
 if(await trackUsage(env,req1,{kind:'comments',count:999}))throw Error('invalid count');
 const bot=new Request('https://x.test/',{headers:{'user-agent':'curl/8'}});await trackUsage(env,bot,{kind:'search'});await trackUsageVisit(env,bot);
 const r=await usageReport(env.DB); if(!r||r.day.visitors!==2||r.week.searches!==3||r.day.threads!==2||r.day.comments!==13||r.day.more!==3||r.day.pairs!==2)throw Error(JSON.stringify(r));
 const html=renderUsageReport(r);if(!html.includes('1,50')||!html.includes('6,50'))throw Error('averages');
 const rows=(await env.DB.prepare('SELECT event_data FROM user_events').all()).results;
 if(rows.some(x=>/192\\.0\\.2|secretAuthor|otherAuthor/.test(x.event_data)))throw Error('private data');
 return new Response('ok');}}`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser'});
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:result.outputFiles[0].text,compatibilityDate:'2026-08-15',d1Databases:['DB'],bindings:{SITE_AUTH_SECRET:'test-secret'}}));
try{const db=await mf.getD1Database('DB');await db.prepare('CREATE TABLE user_events (id INTEGER PRIMARY KEY, user_id INTEGER, event_type TEXT, event_data TEXT, timestamp TEXT)').run();const response=await mf.dispatchFetch('https://x.test/');assert.equal(response.status,200,await response.clone().text());console.log('usage metrics passed');}finally{await mf.dispose();}
