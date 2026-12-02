import {createHash,createHmac,scryptSync,timingSafeEqual,randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
const CATEGORIES=['料理','店内','お酒','ラベル','ロゴ','ポスター','その他'];
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/;
const MAX=500*1024*1024,PART=8*1024*1024;
const SITE='https://toraikura.github.io/akasaka-building-os-preview/staff/assets/';
const now=()=>Math.floor(Date.now()/1000);
const sha=value=>createHash('sha256').update(value).digest('hex');
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
const fail=(status,detail)=>{throw Object.assign(new Error(detail),{status});};
const safeTitle=title=>String(title).normalize('NFKC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g,'_').trim().slice(0,150)||'素材';
async function json(request,limit=120000){
  if(Number(request.headers.get('content-length')||0)>limit)fail(413,'送信内容が大きすぎます。');
  const text=await request.text();if(text.length>limit)fail(413,'送信内容が大きすぎます。');
  try{return JSON.parse(text);}catch{fail(400,'送信内容を確認してください。');}
}
function publisher(request,env){
  const token=request.headers.get('authorization')?.replace(/^Bearer /,'')||'';
  if(!env.SYNC_KEY_HASH||!equal(sha(token),env.SYNC_KEY_HASH))fail(401,'認証が必要です。');
}
async function user(request,env){
  const token=request.headers.get('authorization')?.replace(/^Bearer /,'')||'';
  if(!HASH.test(token))fail(401,'スタッフPINでログインしてください。');
  const row=await env.DB.prepare(`SELECT a.id,a.username,a.display_name,a.role,a.pin_hash,s.account_hash
    FROM asset_sessions s JOIN asset_staff a ON a.id=s.staff_id
    WHERE s.token_hash=? AND s.expires_at>? AND a.active=1`).bind(sha(token),now()).first();
  if(!row||!equal(sha(row.pin_hash),row.account_hash))fail(401,'スタッフPINでログインしてください。');
  return {id:row.id,username:row.username,display_name:row.display_name,role:row.role};
}
async function login(request,env){
  const input=await json(request,1024),time=now(),ip=sha(request.headers.get('cf-connecting-ip')||'unknown'),id=crypto.randomUUID();
  // Reserve before verification so parallel guesses cannot skip the limit.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM asset_attempts WHERE attempted_at<?').bind(time-900),
    env.DB.prepare('INSERT INTO asset_attempts(id,ip_hash,attempted_at) VALUES(?,?,?)').bind(id,ip,time)
  ]);
  const counts=await env.DB.prepare('SELECT count(*) total,sum(CASE WHEN ip_hash=? THEN 1 ELSE 0 END) local FROM asset_attempts WHERE attempted_at>?').bind(ip,time-900).first();
  if(counts.total>50||counts.local>10)fail(429,'試行回数が多すぎます。15分後にお試しください。');
  if(!/^\d{4}$/.test(input.pin||''))fail(401,'PINを確認してください。');
  const accounts=(await env.DB.prepare('SELECT * FROM asset_staff WHERE active=1 ORDER BY id').all()).results,matches=[];
  for(const account of accounts){
    const parts=account.pin_hash.split('$');if(parts.length!==3||parts[0]!=='scrypt')continue;
    const digest=scryptSync(input.pin,Buffer.from(parts[1],'hex'),64,{N:16384,r:8,p:1,maxmem:64*1024*1024}).toString('hex');
    if(equal(digest,parts[2]))matches.push(account);
  }
  if(matches.length!==1)fail(401,'PINを確認してください。');
  const account=matches[0],token=randomBytes(32).toString('hex');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM asset_attempts WHERE id=?').bind(id),
    env.DB.prepare('DELETE FROM asset_sessions WHERE expires_at<?').bind(time),
    env.DB.prepare('INSERT INTO asset_sessions(token_hash,staff_id,account_hash,expires_at) VALUES(?,?,?,?)').bind(sha(token),account.id,sha(account.pin_hash),time+7*86400)
  ]);return reply({token,display_name:account.display_name});
}
async function asset(env,id){
  if(!UUID.test(id))fail(404,'素材が見つかりません。');
  const record=await env.DB.prepare('SELECT metadata FROM cloud_assets WHERE id=?').bind(id).first();
  if(!record)fail(404,'素材が見つかりません。');return JSON.parse(record.metadata);
}
function fileLink(request,env,item,variant,ttl=120){
  if(!item.files[variant])fail(404,'この形式はありません。');
  const expires=now()+ttl,signature=createHmac('sha256',env.SYNC_KEY_HASH).update(`${item.id}/${variant}/${expires}`).digest('hex');
  return new URL(`/file/${item.id}/${variant}?expires=${expires}&signature=${signature}`,request.url).href;
}
async function list(request,env){
  const url=new URL(request.url),q=(url.searchParams.get('q')||'').toLowerCase(),category=url.searchParams.get('category')||'',offset=Number(url.searchParams.get('offset')||0);
  if(q.length>150||!['',...CATEGORIES].includes(category)||!Number.isSafeInteger(offset)||offset<0)fail(422,'検索条件を確認してください。');
  const condition="(?='' OR category=?) AND (?='' OR instr(lower(title||' '||original_name),?)>0)",args=[category,category,q,q];
  const rows=(await env.DB.prepare(`SELECT metadata FROM cloud_assets WHERE ${condition} ORDER BY created_at DESC,id DESC LIMIT 60 OFFSET ?`).bind(...args,offset).all()).results;
  const total=await env.DB.prepare(`SELECT count(*) total FROM cloud_assets WHERE ${condition}`).bind(...args).first();
  const summary=await env.DB.prepare('SELECT count(*) count,coalesce(sum(original_size),0) bytes FROM cloud_assets').first();
  const items=rows.map(row=>{const item=JSON.parse(row.metadata);return {...item,files:undefined,original_url:fileLink(request,env,item,'original',600),social_url:item.files.social?fileLink(request,env,item,'social',600):null,preview_url:item.files.preview?fileLink(request,env,item,'preview',600):null};});
  return reply({items,total:total.total,...summary,working:0,categories:CATEGORIES});
}
async function download(request,env,id,variant){
  if(!UUID.test(id)||!['original','social','preview'].includes(variant))fail(404,'素材が見つかりません。');
  const url=new URL(request.url),expires=Number(url.searchParams.get('expires')),signature=url.searchParams.get('signature')||'';
  const expected=createHmac('sha256',env.SYNC_KEY_HASH).update(`${id}/${variant}/${expires}`).digest('hex');
  if(!Number.isInteger(expires)||expires<now()||expires>now()+610||!equal(signature,expected))fail(401,'保存リンクの期限が切れました。素材置き場からもう一度保存してください。');
  const item=await asset(env,id),file=item.files[variant];if(!file)fail(404,'この形式はありません。');
  let selected,status=200;const range=request.headers.get('range');
  if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);if(!match||(!match[1]&&!match[2]))fail(416,'取得範囲を確認してください。');
    const start=match[1]?Number(match[1]):Math.max(0,file.size-Number(match[2])),end=match[1]&&match[2]?Math.min(Number(match[2]),file.size-1):file.size-1;
    if(start>end||start<0||start>=file.size)fail(416,'取得範囲を確認してください。');selected={offset:start,length:end-start+1};status=206;
  }
  const name=safeTitle(item.title)+(variant==='social'?'_SNS':'')+file.extension;
  const headers=new Headers({'Content-Type':variant==='preview'?'image/webp':variant==='social'&&file.extension==='.png'?'image/png':variant==='social'?'image/jpeg':'application/octet-stream',
    'Content-Length':String(selected?.length??file.size),'Accept-Ranges':'bytes','Content-Disposition':variant==='preview'?'inline':`attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Content-Security-Policy':"default-src 'none'; sandbox allow-downloads",'Cache-Control':variant==='preview'?'private, max-age=300':'private, no-store'});
  if(selected)headers.set('Content-Range',`bytes ${selected.offset}-${selected.offset+selected.length-1}/${file.size}`);
  if(request.method==='HEAD')return new Response(null,{status,headers});
  const object=await env.BUCKET.get(file.key,selected?{range:selected}:undefined);if(!object)fail(503,'素材を取得できませんでした。もう一度お試しください。');
  return new Response(object.body,{status,headers});
}
function checkedFiles(input){
  if(!UUID.test(input.id)||typeof input.title!=='string'||!CATEGORIES.includes(input.category)||!Number.isSafeInteger(input.original_size)||input.original_size<1||input.original_size>MAX)fail(422,'素材情報が正しくありません。');
  const files={};
  for(const [variant,file] of Object.entries(input.files||{})){
    if(!['original','social','preview'].includes(variant)||!HASH.test(file.sha256)||!Number.isSafeInteger(file.size)||file.size<1||file.size>MAX||!/^\.[a-z0-9]{1,12}$/.test(file.extension))fail(422,'ファイル情報が正しくありません。');
    files[variant]={size:file.size,sha256:file.sha256,extension:file.extension,key:`assets/${input.id}/${variant}/${file.sha256}${file.extension}`};
  }
  if(!files.original||files.original.size!==input.original_size||files.original.sha256!==input.sha256)fail(422,'原本情報が一致しません。');return files;
}
function objectKey(url){
  const id=url.searchParams.get('asset'),variant=url.searchParams.get('variant'),digest=url.searchParams.get('sha256'),ext=url.searchParams.get('extension');
  if(!UUID.test(id||'')||!['original','social','preview'].includes(variant)||!HASH.test(digest||'')||!/^\.[a-z0-9]{1,12}$/.test(ext||''))fail(422,'送信先が正しくありません。');
  return {key:`assets/${id}/${variant}/${digest}${ext}`,sha256:digest};
}
async function sync(request,env,path){
  publisher(request,env);const url=new URL(request.url);
  if(path==='/internal/staff'&&request.method==='POST'){
    const {accounts}=await json(request);if(!Array.isArray(accounts)||accounts.length>30)fail(422,'アカウント情報が正しくありません。');
    const statements=[env.DB.prepare('UPDATE asset_staff SET active=0')];
    for(const account of accounts){
      if(!UUID.test(account.id)||!/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(account.pin_hash)||typeof account.username!=='string')fail(422,'アカウント情報が正しくありません。');
      statements.push(env.DB.prepare('INSERT INTO asset_staff(id,username,display_name,pin_hash,active,role) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET username=excluded.username,display_name=excluded.display_name,pin_hash=excluded.pin_hash,active=excluded.active,role=excluded.role').bind(account.id,account.username,account.display_name,account.pin_hash,account.active?1:0,account.role||'staff'));
    }await env.DB.batch(statements);return reply({ok:true,count:accounts.length});
  }
  if(path==='/internal/prepare'&&request.method==='POST'){
    const input=await json(request),files=checkedFiles(input),missing=[];
    for(const [variant,file] of Object.entries(files)){const head=await env.BUCKET.head(file.key);if(!head||head.size!==file.size||head.customMetadata?.sha256!==file.sha256)missing.push(variant);}
    return reply({missing,files});
  }
  if(path==='/internal/object'&&request.method==='PUT'){
    const target=objectKey(url),size=Number(request.headers.get('content-length'));
    if(!Number.isSafeInteger(size)||size<1||size>32*1024*1024)fail(413,'分割送信が必要です。');
    await env.BUCKET.put(target.key,request.body,{sha256:target.sha256,customMetadata:{sha256:target.sha256}});return reply({ok:true,size});
  }
  if(path==='/internal/multipart'&&request.method==='POST'){
    const target=objectKey(url),upload=await env.BUCKET.createMultipartUpload(target.key,{customMetadata:{sha256:target.sha256}});return reply({uploadId:upload.uploadId});
  }
  if(path==='/internal/part'&&request.method==='PUT'){
    const target=objectKey(url),uploadId=url.searchParams.get('uploadId'),partNumber=Number(url.searchParams.get('partNumber'));
    if(!uploadId||!Number.isInteger(partNumber)||partNumber<1||partNumber>65)fail(422,'分割送信情報が正しくありません。');
    const length=Number(request.headers.get('content-length'));if(!length||length>PART)fail(413,'分割送信量が大きすぎます。');
    const bytes=await request.arrayBuffer();if(bytes.byteLength!==length||!equal(sha(Buffer.from(bytes)),request.headers.get('upload-checksum')||''))fail(422,'分割データの検証に失敗しました。');
    return reply(await env.BUCKET.resumeMultipartUpload(target.key,uploadId).uploadPart(partNumber,bytes));
  }
  if(path==='/internal/complete'&&request.method==='POST'){
    const target=objectKey(url),input=await json(request,12000);
    if(!input.uploadId||!Array.isArray(input.parts)||input.parts.length<1||input.parts.length>65||input.parts.some((p,i)=>p.partNumber!==i+1||typeof p.etag!=='string'))fail(422,'分割送信情報が正しくありません。');
    const object=await env.BUCKET.resumeMultipartUpload(target.key,input.uploadId).complete(input.parts);return reply({ok:true,size:object.size});
  }
  if(path==='/internal/abort'&&request.method==='POST'){
    const target=objectKey(url),input=await json(request,2000);if(typeof input.uploadId!=='string')fail(422,'送信情報が正しくありません。');
    await env.BUCKET.resumeMultipartUpload(target.key,input.uploadId).abort();return reply({ok:true});
  }
  if(path==='/internal/publish'&&request.method==='POST'){
    const input=await json(request),files=checkedFiles(input);
    for(const file of Object.values(files)){const head=await env.BUCKET.head(file.key);if(!head||head.size!==file.size||head.customMetadata?.sha256!==file.sha256)fail(409,'ファイルの保存確認が終わっていません。');}
    const item={...input,files,status:'ready',title:safeTitle(input.title),cloud_published_at:new Date().toISOString()};
    await env.DB.prepare('INSERT INTO cloud_assets(id,title,category,original_name,original_size,created_at,metadata,source_version) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,category=excluded.category,original_name=excluded.original_name,original_size=excluded.original_size,created_at=excluded.created_at,metadata=excluded.metadata,source_version=excluded.source_version').bind(item.id,item.title,item.category,item.original_name,item.original_size,item.created_at,JSON.stringify(item),item.source_version||item.updated_at).run();
    return reply({ok:true,id:item.id,source_version:item.source_version||item.updated_at});
  }
  if(path==='/internal/inventory'&&request.method==='GET')return reply({items:(await env.DB.prepare('SELECT id,source_version FROM cloud_assets').all()).results});
  if(path.startsWith('/internal/verify/')&&request.method==='GET'){
    const [,,,id,variant]=path.split('/'),item=await asset(env,id),file=item.files[variant];if(!file)fail(404,'素材が見つかりません。');
    const object=await env.BUCKET.get(file.key);if(!object)fail(404,'素材が見つかりません。');return new Response(object.body,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(object.size)}});
  }
  fail(404,'ページが見つかりません。');
}
async function route(request,env){
  const url=new URL(request.url),path=url.pathname;
  if(path==='/health')return reply({ok:true});
  if(path==='/')return Response.redirect(SITE,302);
  if(path.startsWith('/internal/'))return sync(request,env,path);
  if(path==='/api/login'&&request.method==='POST')return login(request,env);
  const file=/^\/file\/([^/]+)\/([^/]+)$/.exec(path);
  if(file&&['GET','HEAD'].includes(request.method))return download(request,env,file[1],file[2]);
  const staff=await user(request,env);
  if(path==='/api/me'&&request.method==='GET')return reply(staff);
  if(path==='/api/logout'&&request.method==='POST'){
    await env.DB.prepare('DELETE FROM asset_sessions WHERE token_hash=?').bind(sha(request.headers.get('authorization').slice(7))).run();return reply({ok:true});
  }
  if(path==='/api/items'&&request.method==='GET')return list(request,env);
  const link=/^\/api\/items\/([^/]+)\/link$/.exec(path);
  if(link&&request.method==='GET'){const item=await asset(env,link[1]);return reply({url:fileLink(request,env,item,url.searchParams.get('variant'))});}
  fail(404,'ページが見つかりません。');
}
export default {async fetch(request,env){
  const origin=request.headers.get('origin'),allowed=new Set(['https://toraikura.github.io',new URL(request.url).origin]);let response;
  try{
    if(origin&&!allowed.has(origin))fail(403,'この送信元からは利用できません。');
    response=request.method==='OPTIONS'?new Response(null,{status:204}):await route(request,env);
  }catch(error){if(!error.status)console.error('Asset request failed',error.name,error.message);response=reply({detail:error.status?error.message:'素材の取得に失敗しました。少し待ってからお試しください。'},error.status||503);}
  const headers=new Headers(response.headers);headers.set('X-Content-Type-Options','nosniff');headers.set('Referrer-Policy','no-referrer');headers.set('X-Robots-Tag','noindex, nofollow, noarchive');
  if(!headers.has('Cache-Control'))headers.set('Cache-Control','no-store');
  if(origin&&allowed.has(origin)){headers.set('Access-Control-Allow-Origin',origin);headers.set('Vary','Origin');headers.set('Access-Control-Allow-Methods','GET, HEAD, POST, OPTIONS');headers.set('Access-Control-Allow-Headers','Authorization, Content-Type');headers.set('Access-Control-Expose-Headers','Content-Disposition, Content-Length');}
  return new Response(response.body,{status:response.status,headers});
}};
