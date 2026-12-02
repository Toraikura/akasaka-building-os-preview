import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PhotoSelection, photoType, photoFilename, canSharePhotos, sharePhotos} from '../../../staff/assets/photo-share.mjs';

const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMXsAAAAASUVORK5CYII=', 'base64');
const blob = () => new Blob([bytes], {type: 'image/png'});
const item = (id, extra = {}) => ({id, title: '店内', social_name: 'social.png', social_size: bytes.length, ...extra});
const tick = () => new Promise(resolve => setImmediate(resolve));
async function finished(batch) {
  for (let i = 0; i < 30; i++) {
    const state = batch.snapshot();
    if (state.items.every(value => ['ready', 'error'].includes(value.state))) return state;
    await tick();
  }
  throw new Error('Preparation did not settle');
}

test('large selections can be prepared and shared beyond the former count and byte limits', async () => {
  const photo = new Blob([new Uint8Array(1024 * 1024)], {type: 'image/png'});
  const batch = new PhotoSelection({fetchPhoto: async () => photo});
  for (let i = 0; i < 32; i++) batch.add(item(String(i), {social_size: photo.size}));
  assert.equal((await finished(batch)).ready, 32);
  let shared;
  await sharePhotos(batch.files(), {canShare: () => true, share: ({files}) => { shared = files; }});
  assert.equal(shared.length, 32);
  batch.clear();
  assert.throws(() => batch.add(item('label', {social_name: 'label.ai'})), /原本/);
  assert.equal(photoType({social_name: null, social_size: null}), null);
  assert.equal(batch.snapshot().count, 0);
});

test('selected files keep their image bytes, MIME types and distinct Japanese names', async () => {
  const batch = new PhotoSelection({fetchPhoto: async () => blob()});
  batch.add(item('a', {title: 'しめ鯖'}));
  batch.add(item('b', {title: 'しめ鯖'}));
  await finished(batch);
  const files = batch.files();
  assert.deepEqual(files.map(file => file.name), ['しめ鯖_SNS.png', 'しめ鯖_SNS_2.png']);
  for (const file of files) {
    assert.equal(file.type, 'image/png');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  }
  const longName = photoFilename(item('c', {title: '🍶'.repeat(120) + '/../bad'}));
  assert.ok(Buffer.byteLength(longName) <= 255);
  assert.ok(!longName.includes('/'));
});

test('preparation is bounded and a deselected in-flight image cannot reappear', async () => {
  const calls = [];
  const batch = new PhotoSelection({fetchPhoto: (photo, signal) => new Promise(resolve => calls.push({photo, signal, resolve}))});
  batch.add(item('a')); batch.add(item('b')); batch.add(item('c'));
  assert.equal(calls.length, 2);
  batch.remove('a');
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve(blob());
  await tick();
  assert.equal(calls.length, 3);
  calls[1].resolve(blob()); calls[2].resolve(blob());
  await finished(batch);
  assert.deepEqual(batch.snapshot().items.map(photo => photo.id), ['b', 'c']);
  assert.equal(batch.files().length, 2);
});

test('retry fetches only failed photos; no partial batch can be handed to the phone', async () => {
  const attempts = new Map();
  const batch = new PhotoSelection({fetchPhoto: async photo => {
    attempts.set(photo.id, (attempts.get(photo.id) || 0) + 1);
    if (photo.id === 'bad' && attempts.get(photo.id) === 1) throw new Error('network');
    return blob();
  }});
  batch.add(item('good')); batch.add(item('bad'));
  let state = await finished(batch);
  assert.equal(state.errors, 1);
  assert.equal(state.complete, false);
  assert.throws(() => batch.files(), /読み込み/);
  batch.retry();
  state = await finished(batch);
  assert.equal(state.complete, true);
  assert.equal(attempts.get('good'), 1);
  assert.equal(attempts.get('bad'), 2);
});

test('unexpected image size or MIME is rejected instead of silently sharing a broken file', async () => {
  for (const wrong of [new Blob([bytes.subarray(0, 10)], {type: 'image/png'}), new Blob([bytes], {type: 'text/html'})]) {
    const batch = new PhotoSelection({fetchPhoto: async () => wrong});
    batch.add(item('a'));
    assert.equal((await finished(batch)).errors, 1);
    assert.throws(() => batch.files(), /読み込み/);
  }
});

test('clearing or logging out aborts preparation and drops private image data', async () => {
  let signal, resolve;
  const batch = new PhotoSelection({fetchPhoto: (photo, inputSignal) => new Promise(done => {signal = inputSignal; resolve = done;})});
  batch.add(item('a'));
  batch.clear();
  assert.equal(signal.aborted, true);
  resolve(blob());
  await tick();
  assert.equal(batch.snapshot().count, 0);
  assert.equal(batch.records.size, 0);
  assert.throws(() => batch.files(), /読み込み/);
});

test('native sharing starts synchronously from the tap and passes only image files', async () => {
  const file = new File([bytes], '店内_SNS.png', {type: 'image/png'});
  let called = false, payload;
  const target = {
    canShare(data) { assert.deepEqual(Object.keys(data), ['files']); return true; },
    share(data) { called = true; payload = data; return Promise.resolve(); }
  };
  const operation = sharePhotos([file], target);
  assert.equal(called, true);
  assert.deepEqual(Object.keys(payload), ['files']);
  assert.equal(payload.files[0], file);
  await operation;
});

test('cancelling the phone share sheet preserves the prepared selection', async () => {
  const batch = new PhotoSelection({fetchPhoto: async () => blob()});
  batch.add(item('a'));
  await finished(batch);
  const target = {canShare: () => true, share: () => Promise.reject(new DOMException('cancel', 'AbortError'))};
  await assert.rejects(sharePhotos(batch.files(), target), {name: 'AbortError'});
  assert.equal(batch.snapshot().complete, true);
  assert.equal(batch.files().length, 1);
});

test('unavailable or blocked native file sharing takes the explicit individual-save path', () => {
  const file = new File([bytes], '写真.png', {type: 'image/png'});
  let calls = 0;
  for (const target of [{}, {canShare: () => false, share: () => calls++}, {canShare: () => {throw new Error('blocked');}, share: () => calls++}]) {
    assert.equal(canSharePhotos([file], target), false);
    assert.throws(() => sharePhotos([file], target), /1枚ずつ/);
  }
  assert.equal(calls, 0);
});

