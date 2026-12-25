import {spawn} from 'node:child_process';
let base='http://127.0.0.1:18082/api';const post=async(p,b,t)=>{let r=await fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json',...(t?{Authorization:'Bearer '+t}:{})},body:JSON.stringify(b)});return r.json()};
let t=(await post('/auth/login',{account:'admin',password:'<REDACTED>'})).data.token;
spawn('<LOCAL_ROOT>/MySQL/MySQL Server 8.0/bin/mysql.exe',['--no-defaults','--host=127.0.0.1','--port=13316','--user=root','gts','-e',"BEGIN; SELECT * FROM t_rule_mode_lock WHERE travel_mode='BUS' FOR UPDATE; DO SLEEP(9); COMMIT;"],{windowsHide:true});
await new Promise(r=>setTimeout(r,700));let from=new Date(Date.now()+1000).toISOString();let r=await post('/admin/rules',{mode:'BUS',baseFactor:0.2,modeFactor:0.05,pointsRatio:99,effectiveFrom:from},t);console.log(JSON.stringify({requestedFrom:from,finishedAt:new Date().toISOString(),response:r}));
