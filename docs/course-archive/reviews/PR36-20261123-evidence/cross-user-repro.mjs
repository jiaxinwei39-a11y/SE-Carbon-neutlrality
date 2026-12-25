import fs from 'node:fs';
const list=await (await fetch('http://127.0.0.1:9246/json/list')).json();
const page=list.find(t=>t.type==='page'); const ws=new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}};
await new Promise(r=>ws.onopen=r);
const send=(method,params={})=>new Promise(r=>{const mid=++id;pending.set(mid,r);ws.send(JSON.stringify({id:mid,method,params}))});
const expr=`(async()=>{
const d=window.__carbonDebug; const call=(url,method='GET',body,headers)=>d.call({url,method,body,headers});
await d.resetDb();await d.loginVia('admin','<REDACTED>');await d.patchProduct('G05',{points:1,stock:100});
const rows=[]; const stamp=Date.now();
for(let i=0;i<2;i++){
 const r=await call('/auth/register','POST',{phone:'0000000000'+i,password:'<REDACTED>',nickname:'review-'+i});d.setToken(r.token);
 const key='review-'+stamp+'-'+i;
 const t=await call('/trips','POST',{clientTripId:key,mode:'BUS',distanceKm:10,startTime:new Date(stamp-3600000).toISOString(),endTime:new Date(stamp-60000).toISOString(),startPlace:'A',endPlace:'B'},{'Idempotency-Key':key});
 const o=await call('/mall/orders','POST',{productId:'G05',quantity:1},{'Idempotency-Key':key});
 rows.push({userId:r.user.id,token:r.token,tripId:t.tripId,orderId:o.orderId});
}
await d.loginVia('admin','<REDACTED>');
const before=await call('/admin/orders');
await d.cancelOrder(rows[1].orderId,'cancel second user order');
const after=[];
for(const row of rows){d.setToken(row.token);after.push({userId:row.userId,account:await call('/points/account'),orders:await call('/orders')});}
return {created:rows.map(({token,...r})=>r),adminList:before,after};
})()`;
const out=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});
fs.writeFileSync('<LOCAL_ROOT>/reviews/se-pr36-20261123/cross-user-repro.json',JSON.stringify(out,null,2));
console.log(JSON.stringify(out.result?.result?.value??out));ws.close();
