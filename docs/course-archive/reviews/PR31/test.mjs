const base='http://127.0.0.1:18082/api';
async function call(p,b,t,m='POST',key){let r=await fetch(base+p,{method:m,headers:{'Content-Type':'application/json',...(t?{Authorization:'Bearer '+t}:{}),...(key?{'Idempotency-Key':key}:{})},body:b?JSON.stringify(b):undefined});return {http:r.status,body:await r.json()}}
let admin=(await call('/auth/login',{account:'admin',password:'<REDACTED>'})).body.data.token;let user=(await call('/auth/login',{account:'00000000000',password:'<REDACTED>'})).body.data.token;
let icon='https://example.com/'+ 'x'.repeat(80)+'.png';let prod=await call('/admin/products',{name:'QA long icon',icon,points:1,stock:2},admin);console.log('create',JSON.stringify(prod));let id=prod.body.data.productId;
console.log('redeem',JSON.stringify(await call('/mall/orders',{productId:id,quantity:1},user,'POST','qa-longicon')));
console.log('fractional patch',JSON.stringify(await call('/admin/products/P001',{points:1.9,stock:2.9},admin,'PATCH')));
console.log('unknown path',JSON.stringify(await call('/not-a-route',null,admin,'GET')));
