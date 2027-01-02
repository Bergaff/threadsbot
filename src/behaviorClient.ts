// One cumulative snapshot per page. Never serialise DOM text, URL or form values.
export const behaviorClient = String.raw`
(function(){
 try {
 if(navigator.webdriver||!navigator.sendBeacon||navigator.doNotTrack==='1'||navigator.globalPrivacyControl||!crypto.randomUUID)return;
 var page=crypto.randomUUID(),visitor=page,now=Date.now();
 try {
   var saved=JSON.parse(localStorage.getItem('tvVisit')||'null');
   if(saved&&saved.until>now&&/^[a-f0-9-]{36}$/.test(saved.id))visitor=saved.id;
   else localStorage.setItem('tvVisit',JSON.stringify({id:visitor,until:now+14*86400000}));
 } catch(e){}
 var ref=document.referrer?new URL(document.referrer).hostname:'';
 var source=new URLSearchParams(location.search).get('utm_source')==='share'?'share':
   !ref?'direct':ref===location.hostname?'internal':
   /(^|\.)google\./.test(ref)?'google':/(^|\.)yandex\./.test(ref)?'yandex':
   /(^|\.)(t\.me|telegram\.org)$/.test(ref)?'telegram':'external';
 var feed=document.getElementById('postsFeed'), cards=function(){return document.querySelectorAll('article.post-card')};
 var state=feed?(cards().length?'cache':document.querySelector('.status-card-error')?'error':'loading'):'home';
 var elapsed=0,from=document.hidden?null:performance.now(),last=now,seq=0,events=[],seen=new Set(),pending=new Map();
 function tick(){
   var t=performance.now();
   if(from!==null){elapsed+=Math.min(t-from,Math.max(0,last+60000-Date.now()+t-from));from=t}
 }
 function activity(){tick();last=Date.now()}
 ['scroll','keydown','pointerdown','touchstart'].forEach(function(k){addEventListener(k,activity,{passive:true})});
 function record(k){
   tick();
   if(['cache','http','browser','manual','budget','loading','error','private','missing','busy','network','empty','throttled'].includes(k))state=k;
   if(events.length<64)events.push([Math.floor(elapsed/1000),k]);
   // Capture short manual attempts between periodic snapshots. The task runs
   // after synchronous DOM updates and carries no post text or URL.
   if(k==='manual'||k==='background_manual'||(events.some(function(e){return e[1]==='load'})&&
     ['loading','cache','http','browser','budget','error','private','missing','busy','network','empty','throttled'].includes(k))){
     setTimeout(flush,0);
   }
 }
 window.tvBehavior=record;
 var previous='';
 function flush(){
   tick();
   var data={visitor:visitor,page:page,source:source,lang:document.documentElement.lang,
    author:feed?location.pathname.split('/@')[1]||'':'',seconds:Math.floor(elapsed/1000),
    depth:seen.size,posts:cards().length,state:state,events:events};
   var key=JSON.stringify(data)+(from===null?'hidden':'');
   if(previous===key||seq>=120)return;
   if(from===null&&events.some(function(e){return e[1]==='manual'})&&events.length<64){
     data.events=events.concat([[data.seconds,'away']]);
   }
   data.seq=++seq;
   try{if(navigator.sendBeacon('/api/behavior',JSON.stringify(data)))previous=key}catch(ignore){}
 }
 function hide(){if(from===null)return;if(state==="loading")record("leave");tick();from=null;pending.forEach(clearTimeout);pending.clear();flush()}
 function resume(){if(from===null){from=performance.now();last=Date.now();observe();if(events.some(function(e){return e[1]==="manual"}))flush()}}
 addEventListener('pagehide',hide);
 addEventListener('pageshow',function(){if(!document.hidden)resume()});
 document.addEventListener('visibilitychange',function(){if(document.hidden)hide();else resume()});
 setTimeout(function(){if(!document.hidden)flush()},10000);
 setInterval(function(){if(!document.hidden)flush()},60000);
 document.addEventListener('click',function(e){
   var b=e.target.closest('button,a,img');if(!b)return;
   var href=b.getAttribute('href')||'';
   if(b.id==='shareProfileBtn')record('share');
   else if(b.id==='favToggleBtn')record('favorite');
   else if((b.getAttribute('onclick')||'').startsWith('copyPostLink'))record('post_share');
   else if(b.matches('.post-media-box img'))record('image');
   else if(href.includes('t.me/share/url'))record('tg_share');
   else if(href.includes('?start=sub_'))record('subscribe');
   else if(href.startsWith('https://t.me/'))record('bot');
 },true);
 document.addEventListener('play',function(e){if(e.target.matches('article video'))record('video')},true);
 var observer;
 function observe(){
   if(!observer)return;
   observer.disconnect();
   cards().forEach(function(c,i){c.dataset.tvIndex=String(i);observer.observe(c)});
 }
 if(feed&&window.IntersectionObserver){
   observer=new IntersectionObserver(function(entries){
     entries.forEach(function(entry){
       var c=entry.target,key=c.dataset.tvIndex;
       if(!entry.isIntersecting||entry.intersectionRatio<0.1){
         clearTimeout(pending.get(c));pending.delete(c);
       }else if(!document.hidden&&!seen.has(key)&&!pending.has(c)){
         pending.set(c,setTimeout(function(){
           pending.delete(c);if(!document.hidden&&c.isConnected)seen.add(key);
         },1000));
       }
     })
   },{threshold:[0,0.1]});
   observe();new MutationObserver(observe).observe(feed,{childList:true});
 }
 }catch(ignore){}
})();
`;
