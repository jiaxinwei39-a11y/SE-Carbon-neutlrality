import fs from 'node:fs';
const port=9242, delay=ms=>new Promise(r=>setTimeout(r,ms));
let pages;for(let i=0;i<40;i++){try{pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();if(pages.some(t=>t.type==='page'))break;}catch{}await delay(250)}
const page=pages.find(t=>t.type==='page'),ws=new WebSocket(page.webSocketDebuggerUrl);let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}};
await new Promise(r=>ws.onopen=r);
const send=(method,params={})=>new Promise(r=>{const id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.result?.exceptionDetails)throw Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value};
for(let i=0;i<40;i++){if(await ev('!!window.__carbonDebug'))break;await delay(200)}
const result=await ev(`(async()=>{
 const d=__carbonDebug;await d.resetDb();await d.loginVia('admin','<REDACTED>');
 const day=n=>{const x=new Date();x.setDate(x.getDate()+n);return x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0')};
 const create=body=>d.call({url:'/admin/rules',method:'POST',body});
 const rule=await create({mode:'BUS',baseFactor:0.2,modeFactor:0.04,pointsRatio:20,effectiveFrom:day(0),version:'QA-RULE-LIVE'});
 await d.loginVia('00000000000','<REDACTED>');
 const trip=await d.call({url:'/trips',method:'POST',headers:{'Idempotency-Key':'QA-RULE-TRIP'},body:{clientTripId:'QA-RULE-TRIP',mode:'BUS',distanceKm:10,startTime:new Date(Date.now()-120000).toISOString(),endTime:new Date(Date.now()-60000).toISOString(),startPlace:'A',endPlace:'B'}});
 await d.loginVia('admin','<REDACTED>');
 const future=await create({mode:'SUBWAY',baseFactor:0.2,modeFactor:0.02,pointsRatio:10,effectiveFrom:day(30),version:'QA-SUBWAY-FUTURE'});
 let earlier;try{earlier={accepted:true,result:await create({mode:'SUBWAY',baseFactor:0.2,modeFactor:0.025,pointsRatio:10,effectiveFrom:day(10),version:'QA-SUBWAY-EARLIER'})}}catch(e){earlier={accepted:false,code:e.code,message:e.message}}
 return {ruleApplied:{expected:{factor:0.04,ratio:20,reduction:1.6,points:32,version:'QA-RULE-LIVE'},actual:{factor:trip.modeFactor,ratio:trip.pointsRatio,reduction:trip.reductionKg,points:trip.awardedPoints,version:trip.ruleVersion},rule},futureInterval:{future,earlier},rules:await d.call({url:'/admin/rules'})};
})()`);
console.log(JSON.stringify(result,null,2));fs.writeFileSync('<LOCAL_ROOT>/reviews/PR40-41-20261130-evidence/targeted.json',JSON.stringify(result,null,2));ws.close();
