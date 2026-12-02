'use strict';
const $ = id => document.getElementById(id);
const base = '/staff/assets/api';
const MAX = 500 * 1024 * 1024;
const CHUNK = 4 * 1024 * 1024;
let csrf = '', queue = [], busy = false, entries = [], total = 0, listing = 0;
let pollTimer, searchTimer, currentAsset, shareFile;
const size = bytes => bytes === 0 ? '0 B' : bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
const itemUrl = (item, variant) => base + '/items/' + item.id + '/' + variant;

async function api(url, options = {}) {
  const response = await fetch(url, {cache: 'no-store', credentials: 'same-origin', ...options,
    headers: {'X-Staff-CSRF': csrf, ...(options.headers || {})}});
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(typeof value.detail === 'string' ? value.detail : '通信できませんでした。もう一度お試しください。');
    error.status = response.status;
    if (response.status === 401 && url !== '/staff/api/login') setSession('');
    throw error;
  }
  return value;
}

function setSession(token) {
  csrf = token;
  $('auth').hidden = Boolean(token);
  $('workspace').hidden = !token;
  $('connection').hidden = true;
  if (!token) clearTimeout(pollTimer);
}

async function loadItems(append = false) {
  if (!csrf) return;
  const generation = ++listing;
  try {
    const params = new URLSearchParams({q: $('search').value.trim(), category: $('category').value, offset: String(append ? entries.length : 0)});
    const data = await api(base + '/items?' + params);
    if (generation !== listing) return;
    entries = append ? [...entries, ...data.items] : data.items;
    total = data.total;
    $('summary').textContent = data.count + '点の素材 · 原本 ' + size(data.bytes);
    $('working').hidden = !data.working;
    const cloud = data.cloud || {};
    $('cloud-status').hidden = !cloud.enabled || !data.count;
    if (cloud.enabled) {
      $('cloud-status').classList.toggle('pending', Boolean(cloud.pending));
      $('cloud-message').textContent = cloud.pending
        ? '共有準備中（' + cloud.ready + ' / ' + data.count + '件）。Macを起動したままお待ちください。' + (cloud.error ? ' ' + cloud.error : '')
        : '共有準備完了。Macを止めても、素材一覧からダウンロードできます。';
      $('cloud-gallery').href = cloud.gallery_url;
    }
    $('list-status').textContent = '';
    renderItems();
    clearTimeout(pollTimer);
    if (data.working || data.cloud?.pending) pollTimer = setTimeout(() => loadItems(false), 3000);
  } catch (error) {
    $('list-status').textContent = error.message;
  }
}

function renderItems() {
  const fragment = document.createDocumentFragment();
  for (const item of entries) {
    const card = $('card-template').content.cloneNode(true);
    const preview = card.querySelector('.card-preview');
    if (item.preview_name) {
      const img = document.createElement('img');
      img.src = itemUrl(item, 'preview') + '?v=' + encodeURIComponent(item.updated_at);
      img.alt = item.title;
      img.loading = 'lazy';
      preview.prepend(img);
      card.querySelector('.file-symbol').hidden = true;
    } else {
      card.querySelector('.file-symbol').textContent = /\.(jpg|jpeg|png|webp|heic|heif|tiff?|bmp|avif)$/.test(item.extension) ? '▧' : '▤';
    }
    card.querySelector('.format').textContent = item.extension.slice(1).toUpperCase();
    preview.setAttribute('aria-label', item.title + 'の詳細を開く');
    preview.onclick = () => openDetail(item);
    const title = card.querySelector('.card-title');
    title.textContent = item.title;
    title.onclick = () => openDetail(item);
    card.querySelector('.card-category').textContent = item.category;
    card.querySelector('.card-meta').textContent = item.social_size ? '原本 ' + size(item.original_size) + ' / SNS ' + size(item.social_size) : size(item.original_size) + (item.status !== 'ready' ? ' · 準備中' : ' · 原本');
    const main = card.querySelector('.download-main');
    const original = card.querySelector('.download-original');
    original.href = itemUrl(item, 'original');
    if (item.social_name) {
      main.href = itemUrl(item, 'social');
      main.textContent = 'SNS用を保存';
    } else {
      main.href = itemUrl(item, 'original');
      main.textContent = '原本を保存';
      original.hidden = true;
    }
    fragment.append(card);
  }
  $('gallery').replaceChildren(fragment);
  $('empty').hidden = entries.length > 0;
  const filtered = $('search').value.trim() || $('category').value;
  $('empty-title').textContent = filtered ? '該当する素材がありません' : '最初の素材を追加しましょう';
  $('empty-description').textContent = filtered ? '検索する名前や分類を変えてお試しください。' : '写真・PDF・ラベル・ロゴ・制作データ。元データはそのまま残ります。';
  $('more').hidden = entries.length >= total;
}

function openDetail(item) {
  currentAsset = item;
  shareFile = null;
  $('detail-category').textContent = item.category;
  $('detail-title').textContent = item.title;
  $('detail-meta').textContent = '原本 ' + size(item.original_size) + (item.social_size ? ' · SNS用 ' + size(item.social_size) : '') +
    (item.width ? ' · ' + item.width + ' × ' + item.height : '');
  $('detail-notice').textContent = item.status !== 'ready' ? '原本は保存済みです。軽量版・名前を準備しています。' : item.naming_status === 'unavailable' ? '自動で名前を付けられなかったため、仮の名前で保存しました。下の欄で変更できます。' : item.notice;
  $('original-name').textContent = '元のファイル名：' + item.original_name;
  $('edit-title').value = item.title;
  $('edit-category').value = item.category;
  $('edit-message').textContent = '';
  const visual = $('detail-visual');
  visual.replaceChildren();
  if (item.preview_name) {
    const image = document.createElement('img');
    image.src = itemUrl(item, 'preview') + '?v=' + encodeURIComponent(item.updated_at);
    image.alt = item.title;
    visual.append(image);
  } else {
    const placeholder = document.createElement('span');
    placeholder.className = 'file-symbol';
    placeholder.textContent = item.extension.slice(1).toUpperCase();
    visual.append(placeholder);
  }
  $('download-social').href = itemUrl(item, 'social');
  $('download-social').hidden = !item.social_name;
  $('download-original').href = itemUrl(item, 'original');
  $('share').hidden = true;
  if (!$('detail').open) $('detail').showModal();
  if (item.social_name && navigator.canShare && navigator.share) prepareShare(item);
}

async function prepareShare(item) {
  try {
    const response = await fetch(itemUrl(item, 'social'), {credentials: 'same-origin'});
    if (!response.ok) return;
    const blob = await response.blob();
    const file = new File([blob], item.title + '_SNS' + item.social_name.slice(item.social_name.lastIndexOf('.')), {type: blob.type});
    if (currentAsset?.id === item.id && navigator.canShare({files: [file]})) {
      shareFile = file;
      $('share').hidden = false;
    }
  } catch (_) {}
}

$('share').onclick = async () => {
  if (!shareFile) return;
  try { await navigator.share({files: [shareFile], title: currentAsset.title}); }
  catch (error) { if (error.name !== 'AbortError') $('edit-message').textContent = '共有できませんでした。「SNS用を保存」をお試しください。'; }
};
$('close-detail').onclick = () => $('detail').close();
$('detail').addEventListener('click', event => { if (event.target === $('detail')) {const rect = $('detail').getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('detail').close();} });
$('detail').addEventListener('close', () => { currentAsset = null; shareFile = null; });
$('edit-form').onsubmit = async event => {
  event.preventDefault();
  if (!currentAsset) return;
  $('save-edit').disabled = true;
  try {
    const item = await api(base + '/items/' + currentAsset.id, {method: 'PATCH', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({title: $('edit-title').value.trim(), category: $('edit-category').value})});
    openDetail(item);
    $('edit-message').textContent = '保存しました';
    await loadItems();
  } catch (error) { $('edit-message').textContent = error.message; }
  finally { $('save-edit').disabled = false; }
};

function remember(key, value) { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (_) {} }
function recalled(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
async function fingerprint(file) {
  // A small head-and-tail fingerprint prevents an unrelated file with the same
  // name/size from resuming another upload, without loading a huge file in RAM.
  const sample = new Blob([file.name, '\n', String(file.size), '\n', String(file.lastModified),
    file.slice(0, 65536), file.slice(Math.max(0, file.size - 65536))]);
  return 'chill-asset-upload:' + await checksum(await sample.arrayBuffer());
}
async function checksum(buffer) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)), value => value.toString(16).padStart(2, '0')).join(''); }

function choose(files) {
  if (busy || !files.length) return;
  queue.push(...Array.from(files).map(file => ({file, category: $('upload-category').value})));
  sendQueue();
}

function sendChunk(url, bytes, headers, update) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', url);
    xhr.timeout = 90_000;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => { if (event.lengthComputable) update(event.loaded); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else { const error = new Error(data.detail || '送信できませんでした。'); error.status = xhr.status; reject(error); }
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error('通信が途切れました。再送すると続きから送れます。'));
    xhr.send(bytes);
  });
}

async function sendQueue() {
  if (busy || !queue.length || !csrf) return;
  busy = true;
  $('pick-files').disabled = $('pick-photos').disabled = true;
  $('upload-progress').hidden = false;
  $('retry').hidden = true;
  $('upload-errors').replaceChildren();
  const batch = queue.slice(), failed = [];
  let saved = 0, duplicates = 0;
  for (let index = 0; index < batch.length; index++) {
    const entry = batch[index], file = entry.file;
    $('progress-title').textContent = 'アップロード ' + (index + 1) + ' / ' + batch.length;
    $('progress-detail').textContent = file.name;
    $('progress').value = 0;
    try {
      if (!file.size) throw new Error('空のファイルは追加できません。');
      if (file.size > MAX) throw new Error('1ファイル500 MBまでです。');
      const key = await fingerprint(file);
      const id = recalled(key) || crypto.randomUUID();
      remember(key, id);
      let state = await api(base + '/uploads', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id, filename: file.name, size: file.size, category: entry.category})});
      while (state.status !== 'complete' && state.offset < file.size) {
        const offset = state.offset;
        const data = await file.slice(offset, offset + CHUNK).arrayBuffer();
        const digest = await checksum(data);
        try {
          state = {...state, ...await sendChunk(base + '/uploads/' + id, data,
            {'X-Staff-CSRF': csrf, 'Upload-Offset': String(offset), 'Upload-Checksum': digest},
            sent => { $('progress').value = (offset + sent) / file.size * 100; $('progress-detail').textContent = file.name + ' · ' + size(offset + sent) + ' / ' + size(file.size); })};
        } catch (error) {
          if (error.status === 409) {
            const latest = await api(base + '/uploads/' + id);
            if (latest.offset <= offset) throw error;
            state = latest;
          } else throw error;
        }
      }
      $('progress-detail').textContent = file.name + ' · 原本を保存しています…';
      const completed = await api(base + '/uploads/' + id + '/complete', {method: 'POST'});
      if (!completed.asset) throw new Error('保存結果を確認できませんでした。');
      remember(key, null);
      saved++;
      if (completed.duplicate) duplicates++;
      $('progress').value = 100;
      await loadItems();
    } catch (error) {
      failed.push(entry);
      const li = document.createElement('li');
      li.textContent = file.name + '：' + error.message;
      $('upload-errors').append(li);
      if (error.status === 401 || error.status === 403) {
        failed.push(...batch.slice(index + 1));
        setSession('');
        $('auth-message').textContent = 'PINを入力すると、未完了の送信を再開できます。';
        break;
      }
    }
  }
  queue = failed;
  busy = false;
  $('pick-files').disabled = $('pick-photos').disabled = false;
  $('retry').hidden = !failed.length;
  $('progress-title').textContent = failed.length ? saved + ' / ' + batch.length + '件 保存済み' : batch.length + '件 保存しました';
  $('progress-detail').textContent = failed.length ? '未完了のファイルは再送できます。保存済みの原本は残ります。' :
    (duplicates ? duplicates + '件は同じ素材が保存済みです。' : '') + '軽量版・名前は順に表示されます。';
  await loadItems();
}

$('retry').onclick = sendQueue;
$('pick-files').onclick = () => $('file-input').click();
$('pick-photos').onclick = () => $('photo-input').click();
for (const id of ['file-input', 'photo-input']) $(id).onchange = event => { choose(event.target.files); event.target.value = ''; };
for (const name of ['dragenter', 'dragover']) $('dropzone').addEventListener(name, event => {event.preventDefault(); if (!busy) $('dropzone').classList.add('dragging');});
for (const name of ['dragleave', 'drop']) $('dropzone').addEventListener(name, event => {event.preventDefault(); $('dropzone').classList.remove('dragging');});
$('dropzone').addEventListener('drop', event => choose(event.dataTransfer.files));
window.addEventListener('beforeunload', event => {if (busy) {event.preventDefault(); event.returnValue = '';}});
$('search').oninput = () => {clearTimeout(searchTimer); searchTimer = setTimeout(() => loadItems(), 250);};
$('category').onchange = () => loadItems();
$('more').onclick = () => loadItems(true);
$('login-form').onsubmit = async event => {
  event.preventDefault();
  $('login-button').disabled = true;
  $('auth-message').textContent = '';
  try {
    const user = await api('/staff/api/login', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({pin: $('pin').value})});
    setSession(user.csrf_token);
    await loadItems();
    if (queue.length) sendQueue();
  } catch (error) { $('auth-message').textContent = error.message; }
  finally { $('pin').value = ''; $('login-button').disabled = false; }
};
api('/staff/api/me').then(user => {setSession(user.csrf_token); loadItems();}).catch(error => {
  setSession('');
  if (error.status !== 401) $('auth-message').textContent = '接続できませんでした。しばらく待ってからログインしてください。';
});
