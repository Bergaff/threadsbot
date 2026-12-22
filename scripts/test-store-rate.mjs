import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
const source=`import {allowStoreSession,cleanStoreSessionRate} from './src/storeRateLimit';
export default {async fetch(req,env){
 const db=env.DB, t=1200000, secret='test-secret', client='client-test';
 const attempts=await Promise.all(Array.from({length:40},()=>allowStoreSession(db,secret,client,'init',t)));
 if(attempts.filter(Boolean).length!==20)throw Error('atomic init limit');
 const recover=await Promise.all(Array.from({length:20},()=>allowStoreSession(db,secret,client,'recover',t)));
 if(recover.filter(Boolean).length!==10)throw Error('recover limit');
 if(!await allowStoreSession(db,secret,'different','init',t)||!await allowStoreSession(db,secret,client,'init',t+600000))throw Error('bucket isolation');
 const rows=(await db.prepare('SELECT bucket FROM store_session_rate').all()).results;
 if(rows.some(r=>r.bucket.includes(client)||r.bucket.length!==64))throw Error('plaintext');
 await cleanStoreSessionRate(db,t+2400001);
 if((await db.prepare('SELECT count(*) n FROM store_session_rate').first()).n!==0)throw Error('cleanup');
 return new Response('ok');}}`;
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.sql':'text'},bundle:true,format:'esm',platform:'browser',write:false});
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-08-15',d1Databases:['DB']}));
try{const r=await mf.dispatchFetch('https://test/');assert.equal(r.status,200,await r.clone().text());console.log('rate limit passed');}finally{await mf.dispose();}
