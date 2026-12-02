import {PhotoSelection, MAX_PHOTOS, photoType, photoFilename, canSharePhotos, sharePhotos} from './photo-share.mjs?v=20261203-bulk1';

const $ = id => document.getElementById(id);
const API = 'https://chill-labo-asset-delivery.toraikura.chatgpt.site';
const KEY = 'chill-asset-cloud-session';
let token = '', entries = [], total = 0, generation = 0, currentAsset, shareFile, searchTimer;
let selecting = false, bulkMessage = '', shareInFlight = false, shareAway = false, shareAttempt = 0;
let singleController, individualURLs = [];
try { token = sessionStorage.getItem(KEY) || ''; } catch {}
const size = bytes => bytes === 0 ? '0 B' : bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' :
  bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const android = /Android/i.test(navigator.userAgent);
const batch = new PhotoSelection({fetchPhoto, onChange: updateBulk});

function session(value) {
  token = value;
  try { value ? sessionStorage.setItem(KEY, value) : sessionStorage.removeItem(KEY); } catch {}
  $('auth').hidden = Boolean(value);
  $('workspace').hidden = !value;
  $('connection').hidden = true;
  if (!value) {
    generation += 1;
    shareAttempt += 1;
    shareInFlight = false;
    singleController?.abort();
    if ($('detail').open) $('detail').close();
    if ($('individual-save').open) $('individual-save').close();
    selecting = false;
    bulkMessage = '';
    batch.clear();
    entries = [];
    $('gallery').replaceChildren();
    $('summary').textContent = '';
    updateSelectionMode();
  }
}

async function api(path, options = {}) {
  const response = await fetch(API + path, {
    cache: 'no-store', credentials: 'omit', ...options,
    headers: {Authorization: 'Bearer ' + token, ...options.headers}
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.detail || '接続できませんでした。もう一度お試しください。');
    error.status = response.status;
    if (response.status === 401 && path !== '/api/login') session('');
    throw error;
  }
  return data;
}

async function load(append = false) {
  if (!token) return;
  const current = ++generation;
  try {
    const data = await api('/api/items?' + new URLSearchParams({
      q: $('search').value.trim(), category: $('category').value, offset: String(append ? entries.length : 0)
    }));
    if (current !== generation || !token) return;
    entries = append ? [...entries, ...data.items] : data.items;
    total = data.total;
    $('summary').textContent = data.count + '点の素材 · 原本 ' + size(data.bytes);
    $('list-status').textContent = '';
    render();
  } catch (error) {
    if (current === generation) $('list-status').textContent = error.message;
  }
}

function render() {
  const fragment = document.createDocumentFragment();
  for (const item of entries) {
    const card = $('card-template').content.cloneNode(true);
    const article = card.querySelector('.asset-card');
    const preview = card.querySelector('.card-preview');
    article.dataset.id = item.id;
    article.dataset.selectable = String(Boolean(photoType(item)));
    if (item.preview_url) {
      const img = document.createElement('img');
      img.src = item.preview_url;
      img.alt = item.title;
      img.loading = 'lazy';
      preview.prepend(img);
      card.querySelector('.file-symbol').hidden = true;
    } else card.querySelector('.file-symbol').textContent = '▤';
    card.querySelector('.format').textContent = item.extension.slice(1).toUpperCase();
    preview.dataset.title = item.title;
    preview.onclick = () => openOrSelect(item);
    const title = card.querySelector('.card-title');
    title.textContent = item.title;
    title.onclick = () => openOrSelect(item);
    const checkbox = card.querySelector('.asset-pick-input');
    checkbox.setAttribute('aria-label', item.title + 'を選択');
    checkbox.onchange = () => togglePhoto(item);
    card.querySelector('.card-category').textContent = item.category;
    card.querySelector('.card-meta').textContent = item.social_size ?
      '原本 ' + size(item.original_size) + ' / SNS ' + size(item.social_size) : size(item.original_size) + ' · 原本';
    const main = card.querySelector('.download-main');
    const original = card.querySelector('.download-original');
    main.textContent = item.social_name ? 'SNS用を保存' : '原本を保存';
    main.href = item.social_url || item.original_url;
    main.onclick = event => save(event, item, item.social_name ? 'social' : 'original');
    original.href = item.original_url;
    original.onclick = event => save(event, item, 'original');
    original.hidden = !item.social_name;
    fragment.append(card);
  }
  $('gallery').replaceChildren(fragment);
  $('empty').hidden = entries.length > 0;
  const filtered = $('search').value.trim() || $('category').value;
  $('empty-title').textContent = filtered ? '該当する素材がありません' : 'まだ共有済みの素材がありません';
  $('empty-description').textContent = filtered ? '検索する名前や分類を変えてお試しください。' :
    '「写真・ファイルを追加」から登録できます。共有の準備が終わるとここに表示されます。';
  $('more').hidden = entries.length >= total;
  updateBulk();
}

function openOrSelect(item) {
  if (selecting && photoType(item)) togglePhoto(item);
  else detail(item);
}

function togglePhoto(item) {
  if (shareInFlight) return;
  bulkMessage = '';
  shareAttempt += 1;
  try { batch.has(item.id) ? batch.remove(item.id) : batch.add(item); }
  catch (error) { bulkMessage = error.message; updateBulk(); }
}

function updateSelectionMode() {
  document.body.classList.toggle('selecting', selecting);
  $('select-photos').setAttribute('aria-pressed', String(selecting));
  $('select-photos').textContent = selecting ? '選択を終了' : '写真を選択';
  $('selection-help').hidden = !selecting;
  updateBulk();
}

function updateBulk(snapshot = batch.snapshot()) {
  $('bulk-bar').hidden = !selecting || !token;
  $('bulk-count').textContent = snapshot.count + ' / ' + MAX_PHOTOS + '枚選択';
  $('bulk-clear').disabled = !snapshot.count || shareInFlight;
  $('bulk-retry').hidden = !snapshot.errors;
  $('bulk-retry').disabled = shareInFlight;
  $('bulk-progress').hidden = !snapshot.count || snapshot.complete;
  $('bulk-progress').max = Math.max(1, snapshot.count);
  $('bulk-progress').value = snapshot.ready;
  let status = '保存したい写真をタップしてください。';
  if (snapshot.complete) status = 'SNS用画像 · ' + size(snapshot.bytes);
  else if (snapshot.errors) status = snapshot.errors + '枚を読み込めませんでした。再試行してください。';
  else if (snapshot.count) status = snapshot.ready + ' / ' + snapshot.count + '枚を読み込み済み…';
  $('bulk-status').textContent = bulkMessage || status;
  $('bulk-share').disabled = !snapshot.complete || shareInFlight;
  let nativeShare = false;
  if (snapshot.complete) nativeShare = canSharePhotos(batch.files(), navigator);
  $('bulk-share').textContent = shareInFlight ? '共有画面を操作中…' :
    snapshot.complete && !nativeShare ? '保存画面を開く' : '写真に保存・共有';
  $('bulk-individual').hidden = !snapshot.complete || !nativeShare;
  $('bulk-individual').disabled = shareInFlight;
  $('bulk-hint').textContent = snapshot.complete && !nativeShare ? 'このブラウザーでは、保存画面から1枚ずつ保存できます。' : ios ? '共有画面の「画像を保存」で写真アプリへ。' :
    android ? '共有画面で保存先を選択。保存先がない場合は「1枚ずつ保存」へ。' :
    '共有画面で保存先を選びます。対応しない場合は1枚ずつ保存できます。';
  for (const card of $('gallery').querySelectorAll('.asset-card')) {
    const eligible = card.dataset.selectable === 'true';
    const checked = batch.has(card.dataset.id);
    card.classList.toggle('is-selected', checked);
    card.querySelector('.asset-pick').hidden = !selecting || !eligible;
    card.querySelector('.asset-pick-input').checked = checked;
    card.querySelector('.asset-pick-input').disabled = shareInFlight;
    const preview = card.querySelector('.card-preview');
    preview.setAttribute('aria-label', preview.dataset.title + (selecting && eligible ? (checked ? 'の選択を解除' : 'を選択') : 'の詳細を開く'));
    if (selecting && eligible) preview.setAttribute('aria-pressed', String(checked));
    else preview.removeAttribute('aria-pressed');
  }
}

async function link(item, variant, signal) {
  return (await api('/api/items/' + item.id + '/link?variant=' + variant, {signal})).url;
}

async function fetchPhoto(item, signal) {
  const url = await link(item, 'social', signal);
  const response = await fetch(url, {credentials: 'omit', cache: 'no-store', signal});
  if (!response.ok) throw new Error('写真を読み込めませんでした。');
  const length = Number(response.headers.get('Content-Length'));
  if (length && length !== item.social_size) throw new Error('写真の容量を確認できませんでした。');
  const blob = await response.blob();
  if (blob.size !== item.social_size || blob.type !== photoType(item)) throw new Error('写真を確認できませんでした。');
  return blob;
}

async function save(event, item, variant) {
  const control = event.currentTarget;
  try { if (Number(new URL(control.href).searchParams.get('expires')) > Date.now() / 1000 + 15) return; } catch {}
  event.preventDefault();
  control.setAttribute('aria-busy', 'true');
  try {
    const url = await link(item, variant);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.rel = 'noopener noreferrer';
    anchor.download = '';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } catch (error) {
    $('list-status').textContent = error.message;
    if ($('detail').open) $('download-message').textContent = error.message;
  } finally { control.removeAttribute('aria-busy'); }
}

function releaseIndividualImages() {
  for (const url of individualURLs) URL.revokeObjectURL(url);
  individualURLs = [];
  $('individual-photos').replaceChildren();
}

function openIndividualSave() {
  if (!batch.snapshot().complete) return;
  releaseIndividualImages();
  $('individual-instructions').textContent = ios ?
    '画像を長押しして「写真に追加」または「画像を保存」を選んでください。' :
    android ? '画像を長押しして保存できます。機種によっては「ダウンロード」に保存されます。' :
    '画像を長押し、または下の保存リンクから1枚ずつ保存できます。';
  for (const file of batch.files()) {
    const url = URL.createObjectURL(file);
    individualURLs.push(url);
    const figure = document.createElement('figure');
    figure.className = 'individual-photo';
    const image = document.createElement('img');
    image.src = url;
    image.alt = file.name.replace(/_SNS(?:_\d+)?\.(?:jpg|png)$/i, '');
    const caption = document.createElement('figcaption');
    caption.textContent = image.alt;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.className = 'secondary';
    anchor.textContent = 'ファイルとして保存';
    figure.append(image, caption, anchor);
    $('individual-photos').append(figure);
  }
  $('individual-save').showModal();
}

function shareSelected() {
  if (shareInFlight || !batch.snapshot().complete) return;
  const files = batch.files();
  if (!canSharePhotos(files, navigator)) { openIndividualSave(); return; }
  const attempt = ++shareAttempt;
  let operation;
  try {
    // No fetch or await here: the share sheet is opened by this tap.
    operation = sharePhotos(files, navigator);
    shareInFlight = true;
    shareAway = false;
    bulkMessage = '';
    updateBulk();
  } catch (error) {
    bulkMessage = error.message;
    updateBulk();
    return;
  }
  Promise.resolve(operation).then(() => {
    if (attempt === shareAttempt) bulkMessage = '共有先に渡しました。保存先で完了したか確認してください。';
  }).catch(error => {
    if (attempt !== shareAttempt) return;
    bulkMessage = error.name === 'AbortError' ? 'キャンセルしました。選択はそのままです。' :
      '共有画面を開けませんでした。「1枚ずつ保存」も利用できます。';
  }).finally(() => {
    if (attempt !== shareAttempt) return;
    shareInFlight = false;
    updateBulk();
  });
}

function detail(item) {
  singleController?.abort();
  currentAsset = item;
  shareFile = null;
  $('detail-category').textContent = item.category;
  $('detail-title').textContent = item.title;
  $('detail-meta').textContent = '原本 ' + size(item.original_size) +
    (item.social_size ? ' · SNS用 ' + size(item.social_size) : '') +
    (item.width ? ' · ' + item.width + ' × ' + item.height : '');
  $('detail-notice').textContent = item.notice || '';
  $('original-name').textContent = '元のファイル名：' + item.original_name;
  $('download-message').textContent = '';
  $('detail-visual').replaceChildren();
  if (item.preview_url) {
    const image = document.createElement('img');
    image.src = item.preview_url;
    image.alt = item.title;
    $('detail-visual').append(image);
  } else {
    const placeholder = document.createElement('span');
    placeholder.className = 'file-symbol';
    placeholder.textContent = item.extension.slice(1).toUpperCase();
    $('detail-visual').append(placeholder);
  }
  $('download-social').hidden = !item.social_name;
  $('download-social').href = item.social_url || '#';
  $('download-social').onclick = event => save(event, item, 'social');
  $('download-original').href = item.original_url;
  $('download-original').onclick = event => save(event, item, 'original');
  $('share').hidden = true;
  if (!$('detail').open) $('detail').showModal();
  if (photoType(item) && navigator.canShare && navigator.share) prepareShare(item);
}

async function prepareShare(item) {
  const controller = new AbortController();
  singleController = controller;
  try {
    const blob = await fetchPhoto(item, controller.signal);
    const file = new File([blob], photoFilename(item), {type: blob.type});
    if (currentAsset?.id === item.id && canSharePhotos([file], navigator)) {
      shareFile = file;
      $('share').hidden = false;
    }
  } catch {}
}

$('select-photos').onclick = () => {
  if (shareInFlight) return;
  selecting = !selecting;
  bulkMessage = '';
  shareAttempt += 1;
  if (!selecting) batch.clear();
  updateSelectionMode();
};
$('bulk-clear').onclick = () => { shareAttempt += 1; bulkMessage = ''; batch.clear(); };
$('bulk-retry').onclick = () => { bulkMessage = ''; batch.retry(); };
$('bulk-share').onclick = shareSelected;
$('bulk-individual').onclick = openIndividualSave;
$('close-individual').onclick = () => $('individual-save').close();
$('individual-save').addEventListener('close', releaseIndividualImages);
$('share').onclick = async () => {
  if (!shareFile) return;
  try { await sharePhotos([shareFile], navigator); }
  catch (error) {
    if (error.name !== 'AbortError') $('download-message').textContent = '共有できませんでした。「SNS用を保存」をお試しください。';
  }
};
$('close-detail').onclick = () => $('detail').close();
$('detail').addEventListener('close', () => { singleController?.abort(); currentAsset = null; shareFile = null; });
for (const id of ['detail', 'individual-save']) {
  $(id).addEventListener('click', event => {
    if (event.target !== $(id)) return;
    const r = $(id).getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) $(id).close();
  });
}
$('search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => load(), 250); };
$('category').onchange = () => load();
$('more').onclick = () => load(true);
$('refresh').onclick = () => load();
$('logout').onclick = async () => { try { await api('/api/logout', {method: 'POST'}); } finally { session(''); } };
$('login-form').onsubmit = async event => {
  event.preventDefault();
  $('login-button').disabled = true;
  $('auth-message').textContent = '';
  try {
    const result = await api('/api/login', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({pin: $('pin').value})
    });
    session(result.token);
    await load();
  } catch (error) { $('auth-message').textContent = error.message; }
  finally { $('pin').value = ''; $('login-button').disabled = false; }
};

function resumePage() {
  if (shareInFlight && shareAway) { shareInFlight = false; updateBulk(); }
  if (token && !$('detail').open && !$('individual-save').open) load();
}
window.addEventListener('blur', () => { if (shareInFlight) shareAway = true; });
window.addEventListener('focus', resumePage);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && shareInFlight) shareAway = true;
  else if (!document.hidden) resumePage();
});
if (token) api('/api/me').then(() => { session(token); load(); }).catch(error => {
  session('');
  if (error.status !== 401) $('auth-message').textContent = '接続できませんでした。少し待ってからお試しください。';
});
else session('');

setInterval(async () => {
  if (document.hidden || !token) return;
  if (!$('individual-save').open) await load();
  if (currentAsset && $('detail').open) {
    const item = currentAsset;
    try {
      const original = await link(item, 'original');
      const social = item.social_name ? await link(item, 'social') : null;
      if (currentAsset?.id === item.id) {
        $('download-original').href = original;
        if (social) $('download-social').href = social;
      }
    } catch {}
  }
}, 240000);

