import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createHash,scryptSync,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';

const hash=x=>createHash('sha256').update(x).digest('hex');
function environment(){
  const sql=new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../drizzle/0000_asset_cloud.sql',import.meta.url),'utf8'));
  const objects=new Map();
  const env={SYNC_KEY_HASH:hash('publisher-test-key'),DB:{
    prepare(query){let values=[];return {bind(...v){values=v;return this;},async first(){return sql.prepare(query).get(...values)||null;},async all(){return {results:sql.prepare(query).all(...values)};},async run(){return sql.prepare(query).run(...values);}};},
    async batch(list){sql.exec('BEGIN');try{const result=[];for(const statement of list)result.push(await statement.run());sql.exec('COMMIT');return result;}catch(e){sql.exec('ROLLBACK');throw e;}}
  },BUCKET:{
    async put(key,body,options){const data=Buffer.from(await new Response(body).arrayBuffer());if(options.sha256!==hash(data))throw new Error('Checksum mismatch');objects.set(key,{data,size:data.length,customMetadata:options.customMetadata});},
    async head(key){return objects.get(key)||null;},
    async get(key,options){const obj=objects.get(key);if(!obj)return null;const range=options?.range;return {...obj,body:range?obj.data.subarray(range.offset,range.offset+range.length):obj.data};}
  }};
  return {env,sql,objects};
}
const origin='https://toraikura.github.io';
function call(env,path,{method='GET',body,token,headers={}}={}){
  return worker.fetch(new Request('https://delivery.example'+path,{method,headers:{Origin:origin,...(body&&!Buffer.isBuffer(body)?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{}),...headers},body:body?(Buffer.isBuffer(body)?body:JSON.stringify(body)):undefined}),env);
}
async function seed(env){
  const salt=Buffer.alloc(16,3),pin='3232';
  const account={id:randomUUID(),username:'qa',display_name:'QA',active:1,role:'staff',pin_hash:`scrypt$${salt.toString('hex')}$${scryptSync(pin,salt,64,{N:16384,r:8,p:1}).toString('hex')}`};
  assert.equal((await call(env,'/internal/staff',{method:'POST',token:'publisher-test-key',body:{accounts:[account]}})).status,200);
  const login=await call(env,'/api/login',{method:'POST',body:{pin}});assert.equal(login.status,200);
  return {account,token:(await login.json()).token};
}
test('PIN authentication, brute-force limit, CORS and revocation',async()=>{
  const {env}=environment();const {token}=await seed(env);
  assert.equal((await call(env,'/api/items')).status,401);
  assert.equal((await call(env,'/api/me',{token})).status,200);
  assert.equal((await call(env,'/api/me',{token,headers:{Origin:'https://untrusted.example'}})).status,403);
  for(let i=0;i<10;i++)assert.equal((await call(env,'/api/login',{method:'POST',body:{pin:'xxxx'}})).status,401);
  assert.equal((await call(env,'/api/login',{method:'POST',body:{pin:'3232'}})).status,429);
  assert.equal((await call(env,'/api/logout',{method:'POST',token})).status,200);
  assert.equal((await call(env,'/api/items',{token})).status,401);
});
test('unverified data stays private; original bytes, ranges and signed downloads survive without Mac',async()=>{
  const {env}=environment();const {token,account}=await seed(env);
  const data=Buffer.from('original-ラベル-data'),digest=hash(data),id=randomUUID();
  const item={id,title:'ラベル',category:'ラベル',original_name:'label.ai',original_size:data.length,sha256:digest,created_at:'2026-12-03T00:00:00Z',updated_at:'v1',extension:'.ai',files:{original:{sha256:digest,size:data.length,extension:'.ai'}}};
  assert.equal((await call(env,'/internal/publish',{method:'POST',token:'publisher-test-key',body:item})).status,409);
  const path='/internal/object?'+new URLSearchParams({asset:id,variant:'original',sha256:digest,extension:'.ai'});
  assert.equal((await call(env,path,{method:'PUT',body:data,headers:{'Content-Length':String(data.length)}})).status,401);
  assert.equal((await call(env,path,{method:'PUT',token:'publisher-test-key',body:data,headers:{'Content-Length':String(data.length)}})).status,200);
  assert.equal((await call(env,'/internal/publish',{method:'POST',token:'publisher-test-key',body:item})).status,200);
  const listing=await (await call(env,'/api/items?q=ラベル',{token})).json();assert.equal(listing.count,1);assert.equal(listing.items[0].title,'ラベル');assert.equal(listing.items[0].files,undefined);assert.match(listing.items[0].original_url,/\/file\//);assert.equal(listing.items[0].social_url,null);
  const link=await (await call(env,`/api/items/${id}/link?variant=original`,{token})).json();
  const downloaded=await worker.fetch(new Request(link.url),env);assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),data);assert.match(downloaded.headers.get('content-disposition'),/attachment/);assert.match(downloaded.headers.get('content-security-policy'),/sandbox allow-downloads/);
  const range=await worker.fetch(new Request(link.url,{headers:{Range:'bytes=2-6'}}),env);assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),data.subarray(2,7));
  const bad=new URL(link.url);bad.searchParams.set('signature','0'.repeat(64));assert.equal((await worker.fetch(new Request(bad),env)).status,401);
  const traversal=await call(env,'/internal/object?asset=../../etc&variant=original&sha256='+digest+'&extension=.ai',{method:'PUT',token:'publisher-test-key',body:data,headers:{'Content-Length':String(data.length)}});assert.equal(traversal.status,422);
  await call(env,'/internal/staff',{method:'POST',token:'publisher-test-key',body:{accounts:[{...account,active:0}]}});
  assert.equal((await call(env,'/api/items',{token})).status,401);
});
