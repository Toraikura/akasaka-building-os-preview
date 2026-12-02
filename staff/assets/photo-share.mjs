export const MAX_PHOTOS = 10;
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

export function photoType(item) {
  if (!Number.isSafeInteger(item.social_size) || item.social_size < 1) return null;
  if (/\.jpe?g$/i.test(item.social_name || '')) return 'image/jpeg';
  if (/\.png$/i.test(item.social_name || '')) return 'image/png';
  return null;
}

export function photoFilename(item) {
  const extension = photoType(item) === 'image/png' ? '.png' : '.jpg';
  const title = Array.from(String(item.title || '写真').normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').trim()).slice(0, 60).join('') || '写真';
  return title + '_SNS' + extension;
}

export function canSharePhotos(files, target) {
  if (!files.length || files.length > MAX_PHOTOS ||
      typeof target?.share !== 'function' || typeof target?.canShare !== 'function') return false;
  try { return target.canShare({files}); } catch { return false; }
}

// Deliberately synchronous up to share(): Safari requires the original tap.
export function sharePhotos(files, target) {
  if (!canSharePhotos(files, target)) {
    throw new Error('このブラウザーでは写真をまとめて共有できません。1枚ずつ保存をご利用ください。');
  }
  return target.share({files});
}

export class PhotoSelection {
  constructor({fetchPhoto, onChange = () => {}, concurrency = 2}) {
    this.fetchPhoto = fetchPhoto;
    this.onChange = onChange;
    this.concurrency = concurrency;
    this.records = new Map();
    this.active = 0;
  }

  has(id) { return this.records.has(id); }

  add(item) {
    if (this.has(item.id)) return;
    if (!photoType(item)) throw new Error('この素材は「原本」から保存してください。');
    if (this.records.size >= MAX_PHOTOS) throw new Error('一度に選べる写真は10枚までです。');
    if (this.snapshot().bytes + item.social_size > MAX_PHOTO_BYTES) {
      throw new Error('選んだ写真の容量が大きいため、枚数を減らしてください。');
    }
    this.records.set(item.id, {item, state: 'queued', blob: null, error: '', controller: null});
    this.notify();
    this.pump();
  }

  remove(id) {
    const record = this.records.get(id);
    this.records.delete(id);
    record?.controller?.abort();
    this.notify();
    this.pump();
  }

  clear() {
    const old = [...this.records.values()];
    this.records.clear();
    old.forEach(record => record.controller?.abort());
    this.notify();
  }

  retry() {
    for (const record of this.records.values()) {
      if (record.state === 'error') { record.state = 'queued'; record.error = ''; }
    }
    this.notify();
    this.pump();
  }

  snapshot() {
    const records = [...this.records.values()];
    const ready = records.filter(record => record.state === 'ready').length;
    const errors = records.filter(record => record.state === 'error').length;
    return {
      count: records.length, ready, errors,
      bytes: records.reduce((sum, record) => sum + record.item.social_size, 0),
      complete: records.length > 0 && ready === records.length,
      items: records.map(record => ({id: record.item.id, title: record.item.title, state: record.state, error: record.error}))
    };
  }

  files() {
    if (!this.snapshot().complete) throw new Error('写真の読み込み完了をお待ちください。');
    const names = new Set();
    return [...this.records.values()].map(record => {
      const base = photoFilename(record.item);
      let name = base, index = 2;
      while (names.has(name.toLowerCase())) {
        const dot = base.lastIndexOf('.');
        name = base.slice(0, dot) + '_' + index++ + base.slice(dot);
      }
      names.add(name.toLowerCase());
      return new File([record.blob], name, {type: photoType(record.item)});
    });
  }

  notify() { this.onChange(this.snapshot()); }

  pump() {
    while (this.active < this.concurrency) {
      const record = [...this.records.values()].find(value => value.state === 'queued');
      if (!record) return;
      record.state = 'loading';
      record.controller = new AbortController();
      this.active += 1;
      this.notify();
      this.load(record);
    }
  }

  async load(record) {
    const timer = setTimeout(() => record.controller.abort(), 45000);
    try {
      const blob = await this.fetchPhoto(record.item, record.controller.signal);
      if (this.records.get(record.item.id) !== record) return;
      if (!blob || blob.size !== record.item.social_size || blob.type !== photoType(record.item)) {
        throw new Error('写真を正しく読み込めませんでした。もう一度お試しください。');
      }
      record.blob = blob;
      record.state = 'ready';
    } catch (error) {
      if (this.records.get(record.item.id) === record) {
        record.state = 'error';
        record.error = error.name === 'AbortError' ? '読み込みを中断しました。' : '写真を読み込めませんでした。再試行してください。';
      }
    } finally {
      clearTimeout(timer);
      this.active -= 1;
      this.notify();
      this.pump();
    }
  }
}

