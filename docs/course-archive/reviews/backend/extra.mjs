const base='http://127.0.0.1:18082/api';
async function req(path,body,token,origin=base){let r=await fetch(origin+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token,'Idempotency-Key':'qa'}:{})},body:body?JSON.stringify(body):undefined});return r.json()}
let login=await req('/auth/login',{account:'00000000000',password:'<REDACTED>'});let t=login.data.token;
let b={clientTripId:'qa-micro',mode:'BUS',distanceKm:10,startPlace:'A',endPlace:'B',startTime:'2026-11-10T00:00:00.123456Z',endTime:'2026-11-10T01:00:00.123456Z'};
let a=await req('/trips',b,t),c=await req('/trips',b,t);console.log('micro replay',a.code,c.code,a.data?.tripId===c.data?.tripId);
let pair=await Promise.all([req('/trips',{...b,clientTripId:'qa-race',distanceKm:10},t),req('/trips',{...b,clientTripId:'qa-race',distanceKm:20},t)]);console.log('conflicting race',pair.map(x=>x.code));
let before=await req('/points/account',null,t);let f=await req('/trips',{...b,clientTripId:'qa-rollback'},t,'http://127.0.0.1:18083/api');let after=await req('/points/account',null,t);console.log('fault',f.code,'account unchanged',JSON.stringify(before.data)===JSON.stringify(after.data));
if(a.code||c.code||a.data.tripId!==c.data.tripId||pair.map(x=>x.code).sort().join(',')!=='0,40904'||f.code!==50000||JSON.stringify(before.data)!==JSON.stringify(after.data))process.exitCode=1;
