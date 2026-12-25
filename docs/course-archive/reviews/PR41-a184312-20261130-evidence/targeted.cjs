
const fs=require('fs'),vm=require('vm'),p=require('path'),ts=require('<LOCAL_ROOT>/SE-Carbon-neutlrality/frontend/node_modules/typescript');
process.env.TZ='Asia/Shanghai';
const root='<LOCAL_ROOT>/reviews/PR41-a184312-20261130-evidence/source',out='<LOCAL_ROOT>/reviews/PR41-a184312-20261130-evidence';
const RealDate=Date;let clock=RealDate.now();
class FakeDate extends RealDate{constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}}
class ApiError extends Error{constructor(message,code,status){super(message);this.code=code;this.status=status}}
function moduleFor(path,stub,extra={}){const code=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const module={exports:{}};const ctx={module,exports:module.exports,require:name=>{if(name==='./http')return stub;throw Error('Unexpected import '+name)},console,Date:FakeDate,setTimeout:cb=>setImmediate(cb),clearTimeout,...extra};vm.runInNewContext(code,ctx,{filename:path});return module.exports;}
const ls=new Map();
const mock=moduleFor(p.join(root,'src/api/mock.ts'),{ApiError},{window:{localStorage:{getItem:k=>ls.get(k)??null,setItem:(k,v)=>ls.set(k,v),removeItem:k=>ls.delete(k)}}});
let token;async function call(url,method='GET',body){const r=await mock.mockRequest({url,method,body,headers:{Authorization:'Bearer '+token,'Idempotency-Key':body?.clientTripId??'qa-key'}});return r.data;}
async function login(account){const r=await call('/auth/login','POST',{account,password:'<REDACTED>'});token=r.token;return r;}
const iso=ms=>{const d=new FakeDate(ms),pad=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())};
(async()=>{
const results=[];
await login('admin');
try{await call('/admin/rules','POST',{mode:'WALK',baseFactor:.2,modeFactor:0,pointsRatio:10,effectiveFrom:'2026-12-01'});results.push({name:'pure-date-rejected',ok:false})}catch(e){results.push({name:'pure-date-rejected',ok:e.code===40011,code:e.code})}
const t0=clock,from=iso(clock+60000),rule=await call('/admin/rules','POST',{mode:'BUS',baseFactor:.2,modeFactor:.04,pointsRatio:20,effectiveFrom:from,version:'QA-LIVE'});
clock+=180000;
await login('00000000000');
const trip=await call('/trips','POST',{clientTripId:'QA-A184-RULE',mode:'BUS',distanceKm:10,startTime:new FakeDate(t0+70000).toISOString(),endTime:new FakeDate(t0+120000).toISOString(),startPlace:'A',endPlace:'B'});
results.push({name:'new-rule-applied-to-trip',ok:trip.awardedPoints===32&&trip.modeFactor===.04&&trip.pointsRatio===20&&trip.ruleVersion==='QA-LIVE',expected:{modeFactor:.04,pointsRatio:20,awardedPoints:32,version:'QA-LIVE'},actual:{modeFactor:trip.modeFactor,pointsRatio:trip.pointsRatio,awardedPoints:trip.awardedPoints,version:trip.ruleVersion},rule});
await login('admin');
await call('/admin/rules','POST',{mode:'SUBWAY',baseFactor:.2,modeFactor:.02,pointsRatio:10,effectiveFrom:iso(clock+30*86400000)});
try{await call('/admin/rules','POST',{mode:'SUBWAY',baseFactor:.2,modeFactor:.025,pointsRatio:10,effectiveFrom:iso(clock+10*86400000)});results.push({name:'earlier-open-interval-rejected',ok:false})}catch(e){results.push({name:'earlier-open-interval-rejected',ok:e.code===40907,code:e.code})}
let request;const api=moduleFor(p.join(root,'src/api/admin.ts'),{request:opts=>{request=opts;return Promise.resolve(opts)}});
await api.createProduct({name:'QA',points:20,stock:2,desc:'说明保留'});
results.push({name:'description-write-mapped',ok:request.body.description==='说明保留'&&!Object.hasOwn(request.body,'desc'),body:request.body});
await api.createRule({mode:'BUS',baseFactor:.2,modeFactor:.04,pointsRatio:20,effectiveFrom:'2026-12-31T12:00:00',version:'custom'});
results.push({name:'rule-full-time-preserved',ok:request.body.effectiveFrom==='2026-12-31T12:00:00',body:request.body});
fs.writeFileSync(p.join(out,'targeted.json'),JSON.stringify({head:'a18431244b81ce8946954800ba313ee836f9c6d8',harness:'TypeScript modules executed in isolated VM; clock advanced past activation; HTTP and browser storage replaced',results},null,2));
console.log(JSON.stringify(results,null,2));console.log('Targeted '+results.filter(r=>r.ok).length+'/'+results.length+' passed');process.exitCode=results.some(r=>!r.ok)?1:0;
})().catch(e=>{console.error(e);process.exitCode=1});
