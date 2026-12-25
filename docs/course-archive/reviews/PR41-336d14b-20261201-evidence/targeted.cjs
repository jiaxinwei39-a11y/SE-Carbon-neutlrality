
const fs=require('fs'),vm=require('vm'),p=require('path'),ts=require('<LOCAL_ROOT>/SE-Carbon-neutlrality/frontend/node_modules/typescript');process.env.TZ='Asia/Shanghai';
const root='<LOCAL_ROOT>/reviews/PR41-336d14b-20261201-evidence/source',out='<LOCAL_ROOT>/reviews/PR41-336d14b-20261201-evidence';
const RealDate=Date;let clock=RealDate.now();class ClockDate extends RealDate{constructor(...a){super(...(a.length?a:[clock]))}static now(){return clock}}
class ApiError extends Error{constructor(m,c,s){super(m);this.code=c;this.status=s}}
const source=fs.readFileSync(p.join(root,'src/api/mock.ts'),'utf8'),js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,moduleObject={exports:{}},ls=new Map();
vm.runInNewContext(js,{module:moduleObject,exports:moduleObject.exports,require:n=>{if(n==='./http')return {ApiError};throw Error(n)},console,Date:ClockDate,setTimeout:cb=>setImmediate(cb),window:{localStorage:{getItem:k=>ls.get(k)??null,setItem:(k,v)=>ls.set(k,v),removeItem:k=>ls.delete(k)}}},{filename:'mock.ts'});
let token,seq=0;const results=[];const check=(name,ok,detail)=>results.push({name,ok:!!ok,detail});
async function call(url,method='GET',body){const r=await moduleObject.exports.mockRequest({url,method,body,query:{page:1,size:100},headers:{Authorization:'Bearer '+token,'Idempotency-Key':body?.clientTripId??'qa'}});return r.data}
async function login(a){token=(await call('/auth/login','POST',{account:a,password:'<REDACTED>'})).token}
function iso(ms){const d=new ClockDate(ms),f=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+f(d.getMonth()+1)+'-'+f(d.getDate())+'T'+f(d.getHours())+':'+f(d.getMinutes())+':'+f(d.getSeconds())}
function tripBody(end,distance=10,mode='BUS'){return {clientTripId:'QA-0725-'+(++seq),mode,distanceKm:distance,startTime:new ClockDate(end-1200000).toISOString(),endTime:new ClockDate(end).toISOString(),startPlace:'A',endPlace:'B'}}
(async()=>{
await login('admin');const t0=clock,from=iso(clock+60000),fromMs=new ClockDate(from).getTime();
const newRule=await call('/admin/rules','POST',{mode:'BUS',baseFactor:.2,modeFactor:.04,pointsRatio:20,effectiveFrom:from});
await login('00000000000');const oldTrip=await call('/trips','POST',tripBody(t0-1000));check('before-activation-uses-old-rule',oldTrip.awardedPoints===15,oldTrip.awardedPoints);
clock=fromMs+120000;
const accountBefore=await call('/points/account'),newBody=tripBody(clock-1000),newTrip=await call('/trips','POST',newBody),accountAfter=await call('/points/account');
check('new-rule-gives-32-and-snapshot',newTrip.awardedPoints===32&&newTrip.modeFactor===.04&&newTrip.pointsRatio===20&&newTrip.ruleVersion===newRule.version,{points:newTrip.awardedPoints,factor:newTrip.modeFactor,ratio:newTrip.pointsRatio,version:newTrip.ruleVersion});
check('account-increases-once-by32',accountAfter.balance-accountBefore.balance===32,{before:accountBefore.balance,after:accountAfter.balance});
const replay=await call('/trips','POST',newBody),afterReplay=await call('/points/account'),flows=await call('/points/flows');
check('idempotent-new-rule-one-ledger',replay.tripId===newTrip.tripId&&afterReplay.balance===accountAfter.balance&&flows.items.filter(f=>f.refId===newTrip.tripId&&f.type==='EARN').length===1,{trip:replay.tripId,balance:afterReplay.balance});
await login('admin');const futureFrom=iso(clock+600000),boundary=new ClockDate(futureFrom).getTime();
const futureRule=await call('/admin/rules','POST',{mode:'BUS',baseFactor:.2,modeFactor:.01,pointsRatio:30,effectiveFrom:futureFrom});
await login('00000000000');const currentTrip=await call('/trips','POST',tripBody(clock-1000));check('future-rule-does-not-affect-current',currentTrip.awardedPoints===32,currentTrip.awardedPoints);
const oldRead=await call('/trips/'+newTrip.tripId);check('old-snapshot-unchanged',JSON.stringify(oldRead)===JSON.stringify(newTrip),oldRead.ruleVersion);
clock=boundary+120000;const justBefore=await call('/trips','POST',tripBody(boundary-1)),atBoundary=await call('/trips','POST',tripBody(boundary));
check('half-open-left-boundary',justBefore.awardedPoints===32&&atBoundary.awardedPoints===57&&atBoundary.ruleVersion===futureRule.version,{before:justBefore.awardedPoints,at:atBoundary.awardedPoints});
const accNoBefore=await call('/points/account');let missing;try{await call('/trips','POST',tripBody(new ClockDate('2020-01-01T12:00:00').getTime()));missing=0}catch(e){missing=e.code}
const accNoAfter=await call('/points/account');check('no-rule40905-no-account-change',missing===40905&&JSON.stringify(accNoBefore)===JSON.stringify(accNoAfter),missing);
await login('admin');await call('/admin/rules','POST',{mode:'SUBWAY',baseFactor:.2,modeFactor:.03,pointsRatio:10,effectiveFrom:iso(clock+30*86400000)});const rBefore=await call('/admin/rules');let overlap;try{await call('/admin/rules','POST',{mode:'SUBWAY',baseFactor:.2,modeFactor:.03,pointsRatio:10,effectiveFrom:iso(clock+10*86400000)});overlap=0}catch(e){overlap=e.code}
const rAfter=await call('/admin/rules');check('overlap40907-no-partial-rule-change',overlap===40907&&JSON.stringify(rBefore)===JSON.stringify(rAfter),overlap);
const precisionFrom=iso(clock+60000),precisionMs=new ClockDate(precisionFrom).getTime();await call('/admin/rules','POST',{mode:'BIKE',baseFactor:1.1,modeFactor:.098999,pointsRatio:1,effectiveFrom:precisionFrom});
clock=precisionMs+120000;await login('00000000000');const precision=await call('/trips','POST',tripBody(clock-1000,.999,'BIKE'));
const exactNumerator=999n*(1100000n-98999n),den=1000000000n,exactFloor=Number(exactNumerator/den);
check('strict-floor-below-one',precision.awardedPoints===exactFloor,{input:{distance:.999,base:1.1,mode:.098999,ratio:1},exactReduction:'0.999999999',expected:exactFloor,actual:precision.awardedPoints,reduction:precision.reductionKg});

await login('admin');
const exactFrom=iso(clock+60000);await call('/admin/rules','POST',{mode:'WALK',baseFactor:.2,modeFactor:.05,pointsRatio:10,effectiveFrom:exactFrom});clock=new ClockDate(exactFrom).getTime()+120000;await login('00000000000');const exactTrip=await call('/trips','POST',tripBody(clock-1000,2,'WALK'));check('exact-integer-three-not-lost',exactTrip.awardedPoints===3,exactTrip.awardedPoints);
for(let i=0;i<24;i++){
 const distanceInt=(i*7919+999)%199999+1,baseInt=200000+(i%6)*170003,modeInt=(i*1777+98999)%baseInt,ratio=1+(i*31)%997;
 await login('admin');const start=iso(clock+60000);await call('/admin/rules','POST',{mode:'WALK',baseFactor:baseInt/1000000,modeFactor:modeInt/1000000,pointsRatio:ratio,effectiveFrom:start});clock=new ClockDate(start).getTime()+120000;await login('00000000000');
 const t=await call('/trips','POST',tripBody(clock-1000,distanceInt/1000,'WALK'));
 const expected=Number(BigInt(distanceInt)*BigInt(baseInt-modeInt)*BigInt(ratio)/1000000000n);
 check('decimal-matrix-'+i,t.awardedPoints===expected,{distance:distanceInt/1000,base:baseInt/1000000,mode:modeInt/1000000,ratio,expected,actual:t.awardedPoints});
}
for(const spec of [{name:'scientific-factor-1e-7',base:.2,mode:1e-7,ratio:1,distance:5,expected:0},{name:'scientific-factor-1e-9',base:.2,mode:1e-9,ratio:1,distance:5,expected:0},{name:'scientific-base-exact-integer',base:1e-7,mode:0,ratio:1000000,distance:10,expected:1}]){
 await login('admin');const start=iso(clock+60000);await call('/admin/rules','POST',{mode:'WALK',baseFactor:spec.base,modeFactor:spec.mode,pointsRatio:spec.ratio,effectiveFrom:start});clock=new ClockDate(start).getTime()+120000;await login('00000000000');const t=await call('/trips','POST',tripBody(clock-1000,spec.distance,'WALK'));check(spec.name,t.awardedPoints===spec.expected,{expected:spec.expected,actual:t.awardedPoints});
}

const report={head:'336d14bbe822397dbc2a0de4eaec3f6aac6e7aaa',harness:'Exact TS module, isolated storage and advanced clock; decimal expected value via BigInt',results};fs.writeFileSync(p.join(out,'targeted.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(results,null,2));console.log('Targeted '+results.filter(x=>x.ok).length+'/'+results.length+' passed');process.exitCode=results.some(x=>!x.ok)?1:0;
})().catch(e=>{console.error(e);process.exitCode=1});
