'use strict';
const $=id=>document.getElementById(id);
const API='https://chill-labo-asset-delivery.toraikura.chatgpt.site';
const KEY='chill-asset-cloud-session';
let token='',entries=[],total=0,generation=0,currentAsset,shareFile,searchTimer;
try{token=sessionStorage.getItem(KEY)||'';}catch(_){}
const size=bytes=>bytes===0?'0 B':bytes>=1024**3?(bytes/1024**3).toFixed(1)+' GB':bytes>=1024**2?(bytes/1024**2).toFixed(1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB';
function session(value){token=value;try{value?sessionStorage.setItem(KEY,value):sessionStorage.removeItem(KEY);}catch(_){}$('auth').hidden=Boolean(value);$('workspace').hidden=!value;$('connection').hidden=true;}
async function api(path,options={}){
  const response=await fetch(API+path,{cache:'no-store',credentials:'omit',...options,headers:{Authorization:'Bearer '+token,...options.headers}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok){const error=new Error(data.detail||'接続できませんでした。もう一度お試しください。');error.status=response.status;if(response.status===401&&path!=='/api/login')session('');throw error;}return data;
}
async function load(append=false){
  if(!token)return;const current=++generation;
  try{
    const data=await api('/api/items?'+new URLSearchParams({q:$('search').value.trim(),category:$('category').value,offset:String(append?entries.length:0)}));
    if(current!==generation)return;entries=append?[...entries,...data.items]:data.items;total=data.total;
    $('summary').textContent=data.count+'点の素材 · 原本 '+size(data.bytes);$('list-status').textContent='';render();
  }catch(error){$('list-status').textContent=error.message;}
}
function render(){
  const fragment=document.createDocumentFragment();
  for(const item of entries){
    const card=$('card-template').content.cloneNode(true),preview=card.querySelector('.card-preview');
    if(item.preview_url){const img=document.createElement('img');img.src=item.preview_url;img.alt=item.title;img.loading='lazy';preview.prepend(img);card.querySelector('.file-symbol').hidden=true;}
    else card.querySelector('.file-symbol').textContent='▤';
    card.querySelector('.format').textContent=item.extension.slice(1).toUpperCase();preview.setAttribute('aria-label',item.title+'の詳細を開く');preview.onclick=()=>detail(item);
    const title=card.querySelector('.card-title');title.textContent=item.title;title.onclick=()=>detail(item);
    card.querySelector('.card-category').textContent=item.category;
    card.querySelector('.card-meta').textContent=item.social_size?'原本 '+size(item.original_size)+' / SNS '+size(item.social_size):size(item.original_size)+' · 原本';
    const main=card.querySelector('.download-main'),original=card.querySelector('.download-original');
    main.textContent=item.social_name?'SNS用を保存':'原本を保存';main.href=item.social_url||item.original_url;main.onclick=event=>save(event,item,item.social_name?'social':'original');
    original.href=item.original_url;original.onclick=event=>save(event,item,'original');original.hidden=!item.social_name;fragment.append(card);
  }
  $('gallery').replaceChildren(fragment);$('empty').hidden=entries.length>0;
  const filtered=$('search').value.trim()||$('category').value;
  $('empty-title').textContent=filtered?'該当する素材がありません':'まだ共有済みの素材がありません';
  $('empty-description').textContent=filtered?'検索する名前や分類を変えてお試しください。':'「写真・ファイルを追加」から登録できます。共有の準備が終わるとここに表示されます。';
  $('more').hidden=entries.length>=total;
}
async function link(item,variant){return (await api('/api/items/'+item.id+'/link?variant='+variant)).url;}
async function save(event,item,variant){
  const control=event.currentTarget;
  try{if(Number(new URL(control.href).searchParams.get('expires'))>Date.now()/1000+15)return;}catch(_){}
  event.preventDefault();control.setAttribute('aria-busy','true');
  try{const url=await link(item,variant);const anchor=document.createElement('a');anchor.href=url;anchor.rel='noopener noreferrer';anchor.download='';document.body.append(anchor);anchor.click();anchor.remove();}
  catch(error){$('list-status').textContent=error.message;if($('detail').open)$('download-message').textContent=error.message;}
  finally{control.removeAttribute('aria-busy');}
}
function detail(item){
  currentAsset=item;shareFile=null;$('detail-category').textContent=item.category;$('detail-title').textContent=item.title;
  $('detail-meta').textContent='原本 '+size(item.original_size)+(item.social_size?' · SNS用 '+size(item.social_size):'')+(item.width?' · '+item.width+' × '+item.height:'');
  $('detail-notice').textContent=item.notice||'';$('original-name').textContent='元のファイル名：'+item.original_name;$('download-message').textContent='';
  $('detail-visual').replaceChildren();if(item.preview_url){const image=document.createElement('img');image.src=item.preview_url;image.alt=item.title;$('detail-visual').append(image);}
  else{const placeholder=document.createElement('span');placeholder.className='file-symbol';placeholder.textContent=item.extension.slice(1).toUpperCase();$('detail-visual').append(placeholder);}
  $('download-social').hidden=!item.social_name;$('download-social').href=item.social_url||'#';$('download-social').onclick=event=>save(event,item,'social');
  $('download-original').href=item.original_url;$('download-original').onclick=event=>save(event,item,'original');$('share').hidden=true;
  if(!$('detail').open)$('detail').showModal();if(item.social_name&&navigator.canShare&&navigator.share)prepareShare(item);
}
async function prepareShare(item){
  try{const url=await link(item,'social'),response=await fetch(url,{credentials:'omit'});if(!response.ok)return;const blob=await response.blob();
    const file=new File([blob],item.title+'_SNS'+item.social_name.slice(item.social_name.lastIndexOf('.')),{type:blob.type});
    if(currentAsset?.id===item.id&&navigator.canShare({files:[file]})){shareFile=file;$('share').hidden=false;}
  }catch(_){}
}
$('share').onclick=async()=>{if(!shareFile)return;try{await navigator.share({files:[shareFile],title:currentAsset.title});}catch(error){if(error.name!=='AbortError')$('download-message').textContent='共有できませんでした。「SNS用を保存」をお試しください。';}};
$('close-detail').onclick=()=>$('detail').close();$('detail').addEventListener('close',()=>{currentAsset=null;shareFile=null;});
$('detail').addEventListener('click',event=>{if(event.target===$('detail')){const r=$('detail').getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)$('detail').close();}});
$('search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>load(),250);};$('category').onchange=()=>load();$('more').onclick=()=>load(true);$('refresh').onclick=()=>load();
$('logout').onclick=async()=>{try{await api('/api/logout',{method:'POST'});}finally{session('');entries=[];$('gallery').replaceChildren();$('summary').textContent='';}};
$('login-form').onsubmit=async event=>{event.preventDefault();$('login-button').disabled=true;$('auth-message').textContent='';
  try{const result=await api('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:$('pin').value})});session(result.token);await load();}
  catch(error){$('auth-message').textContent=error.message;}finally{$('pin').value='';$('login-button').disabled=false;}
};
window.addEventListener('focus',()=>{if(token&&!$('detail').open)load();});
if(token)api('/api/me').then(()=>{session(token);load();}).catch(error=>{session('');if(error.status!==401)$('auth-message').textContent='接続できませんでした。少し待ってからお試しください。';});else session('');

// Refresh real links while the page is open; direct links preserve the user's click.
setInterval(async()=>{
  if(document.hidden||!token)return;
  await load();
  if(currentAsset&&$('detail').open){
    const item=currentAsset;
    try{const original=await link(item,'original'),social=item.social_name?await link(item,'social'):null;
      if(currentAsset?.id===item.id){$('download-original').href=original;if(social)$('download-social').href=social;}
    }catch(_){}
  }
},240000);
