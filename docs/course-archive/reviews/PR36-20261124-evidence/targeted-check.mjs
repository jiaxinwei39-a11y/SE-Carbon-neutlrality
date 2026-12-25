import fs from 'node:fs';
const output='<LOCAL_ROOT>/reviews/se-pr36-20261124/targeted-check.json';
const list=await(await fetch('http://127.0.0.1:9256/json/list')).json();
const ws=new WebSocket(list.find(x=>x.type==='page').webSocketDebuggerUrl);
let id=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}};
await new Promise(r=>ws.onopen=r);
const send=(method,params={})=>new Promise(r=>{const mid=++id;pending.set(mid,r);ws.send(JSON.stringify({id:mid,method,params}))});
const ev=async code=>{const r=await send('Runtime.evaluate',{expression:code,awaitPromise:true,returnByValue:true});if(r.result?.exceptionDetails)throw Error(JSON.stringify(r.result.exceptionDetails));return r.result?.result?.value};
const results=[];const check=(name,ok,detail)=>{results.push({name,ok,detail});console.log((ok?'PASS ':'FAIL ')+name+' '+JSON.stringify(detail??''))};
const initial=await ev(`(async()=>{
const d=window.__carbonDebug;await d.resetDb();await d.loginVia('admin','<REDACTED>');await d.patchProduct('G05',{points:20,stock:2});
const now=Date.now(),rows=[];
for(let i=0;i<2;i++){
 const a=await d.call({url:'/auth/register',method:'POST',body:{phone:'0000000000'+i,password:'<REDACTED>',nickname:'independent-'+i}});d.setToken(a.token);
 const key='review-'+now+'-'+i;const t=await d.call({url:'/trips',method:'POST',headers:{'Idempotency-Key':key},body:{clientTripId:key,mode:'BUS',distanceKm:20,startTime:new Date(now-7200000).toISOString(),endTime:new Date(now-3600000).toISOString(),startPlace:'A',endPlace:'B'}});
 const o=await d.call({url:'/mall/orders',method:'POST',headers:{'Idempotency-Key':key},body:{productId:'G05',quantity:1}});rows.push({userId:a.user.id,token:a.token,tripId:t.tripId,orderId:o.orderId});
}
window.__reviewRows=rows;await d.loginVia('admin','<REDACTED>');await d.cancelOrder(rows[1].orderId,'independent cancel B');
async function read(){let out=[];for(const r of rows){d.setToken(r.token);out.push({account:await d.call({url:'/points/account'}),orders:await d.call({url:'/orders',query:{size:50}}),flows:await d.call({url:'/points/flows',query:{size:50}})});}await d.loginVia('admin','<REDACTED>');return JSON.parse(JSON.stringify({users:out,product:(await d.call({url:'/admin/products',query:{size:50}})).items.find(x=>x.productId==='G05')}))}
const once=await read();await d.cancelOrder(rows[1].orderId,'repeat cancel B');const twice=await read();
await d.call({url:'/admin/orders/'+rows[0].orderId+'/fulfill',method:'POST'});const fulfilled=await read();
return {rows:rows.map(({token,...r})=>r),once,twice,fulfilled};
})()`);
const [a,b]=initial.rows;
check('different users receive different trip IDs',a.tripId!==b.tripId,initial.rows.map(x=>x.tripId));
check('different users receive different order IDs',a.orderId!==b.orderId,initial.rows.map(x=>x.orderId));
check('cancelling B leaves A order CREATED',initial.once.users[0].orders.items[0].status==='CREATED');
check('cancelling B restores B balance only',initial.once.users[0].account.balance===10&&initial.once.users[1].account.balance===30,initial.once.users.map(x=>x.account.balance));
const reversals=(s,n,id)=>s.users[n].flows.items.filter(x=>x.type==='REVERSE'&&x.refId===id);
check('B has one linked reversal worth 20',reversals(initial.once,1,b.orderId).length===1&&reversals(initial.once,1,b.orderId)[0].amount===20);
check('A has no reversal',initial.once.users[0].flows.items.every(x=>x.type!=='REVERSE'));
check('cancellation restores one stock',initial.once.product.stock===1,initial.once.product.stock);
check('repeated cancellation preserves balances',JSON.stringify(initial.once.users.map(x=>x.account))===JSON.stringify(initial.twice.users.map(x=>x.account)));
check('repeated cancellation keeps one reversal and one stock',reversals(initial.twice,1,b.orderId).length===1&&initial.twice.product.stock===1);
check('fulfilling A does not alter B cancelled status',initial.fulfilled.users[0].orders.items[0].status==='FULFILLED'&&initial.fulfilled.users[1].orders.items[0].status==='CANCELLED');
check('fulfillment does not refund or change stock',initial.fulfilled.users[0].account.balance===10&&initial.fulfilled.users[1].account.balance===30&&initial.fulfilled.product.stock===1);
async function reload(){await send('Page.reload');for(let i=0;i<50;i++){await new Promise(r=>setTimeout(r,100));try{if(await ev('!!window.__carbonDebug'))return;}catch{}}throw Error('reload timeout')}
await ev(`(()=>{let d=JSON.parse(localStorage.getItem('carbon_mock_db_v3'));delete d.seq;localStorage.setItem('carbon_mock_db_v3',JSON.stringify(d));return true})()`);await reload();
const migrated=await ev(`(async()=>{const d=window.__carbonDebug;const a=await d.call({url:'/auth/register',method:'POST',body:{phone:'00000000000',password:'<REDACTED>'}});d.setToken(a.token);const now=Date.now(),key='migration-'+now;const t=await d.call({url:'/trips',method:'POST',headers:{'Idempotency-Key':key},body:{clientTripId:key,mode:'BUS',distanceKm:20,startTime:new Date(now-7200000).toISOString(),endTime:new Date(now-3600000).toISOString(),startPlace:'C',endPlace:'D'}});const o=await d.call({url:'/mall/orders',method:'POST',headers:{'Idempotency-Key':key},body:{productId:'G05',quantity:1}});return {tripId:t.tripId,orderId:o.orderId,seq:JSON.parse(localStorage.getItem('carbon_mock_db_v3')).seq}})()`);
check('old snapshot without cursor still allocates new trip ID',![a.tripId,b.tripId].includes(migrated.tripId),migrated.tripId);
check('old snapshot without cursor still allocates new order ID',![a.orderId,b.orderId].includes(migrated.orderId),migrated.orderId);
check('global cursors persist to snapshot',migrated.seq.trip>0&&migrated.seq.order>0,migrated.seq);
await reload();
const persisted=await ev(`(async()=>{const d=window.__carbonDebug;await d.loginVia('admin','<REDACTED>');await d.patchProduct('G05',{stock:1});const a=await d.call({url:'/auth/register',method:'POST',body:{phone:'00000000000',password:'<REDACTED>'}});d.setToken(a.token);const now=Date.now(),key='persist-'+now;const t=await d.call({url:'/trips',method:'POST',headers:{'Idempotency-Key':key},body:{clientTripId:key,mode:'BUS',distanceKm:20,startTime:new Date(now-7200000).toISOString(),endTime:new Date(now-3600000).toISOString(),startPlace:'E',endPlace:'F'}});const o=await d.call({url:'/mall/orders',method:'POST',headers:{'Idempotency-Key':key},body:{productId:'G05',quantity:1}});return {tripId:t.tripId,orderId:o.orderId}})()`);
check('refresh preserves unique trip allocation',![a.tripId,b.tripId,migrated.tripId].includes(persisted.tripId),persisted.tripId);
check('refresh preserves unique order allocation',![a.orderId,b.orderId,migrated.orderId].includes(persisted.orderId),persisted.orderId);
await ev(`(()=>{const db=JSON.parse(localStorage.getItem('carbon_mock_db_v3'));const aa=db.buckets.find(x=>x[0]===${JSON.stringify(a.userId)})[1];const bb=db.buckets.find(x=>x[0]===${JSON.stringify(b.userId)})[1];bb.orders[0].orderId=aa.orders[0].orderId;localStorage.setItem('carbon_mock_db_v3',JSON.stringify(db));return true})()`);await reload();
const guarded=await ev(`(async()=>{const d=window.__carbonDebug;await d.loginVia('admin','<REDACTED>');const relevant=()=>{const db=JSON.parse(localStorage.getItem('carbon_mock_db_v3'));return JSON.stringify({buckets:db.buckets,products:db.products})};const before=relevant();const errors=[];for(const op of ['cancel','fulfill']){try{await d.call({url:'/admin/orders/${a.orderId}/'+op,method:'POST',body:{reason:'historical duplicate'}});errors.push(0)}catch(e){errors.push(e.code)}}return {errors,unchanged:before===relevant()}})()`);
check('historical duplicate order IDs reject cancel and fulfill',guarded.errors.every(x=>x===50000),guarded.errors);
check('duplicate rejection changes no account/order/flow/inventory',guarded.unchanged);
fs.writeFileSync(output,JSON.stringify({head:'e026ea5b5a1b2942ee8036ff94aeea1061768887',results,initial,migrated,persisted,guarded},null,2));
console.log('Targeted result '+results.filter(x=>x.ok).length+'/'+results.length);ws.close();process.exit(results.every(x=>x.ok)?0:1);

