import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function trackId(relPath) {
  return crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 16);
}

/**
 * The track index is stored as an atomic JSON file (write tmp + rename).
 * Plenty for a library of thousands of tracks and zero dependencies.
 */
export class Store {
  constructor(file) {
    this.file = file;
    this.tracks = new Map();
    this.version = 0;
    this.dirty = false;
    this._timer = null;
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const t of raw.tracks ?? []) this.tracks.set(t.id, t);
      this.version = raw.version ?? 0;
    } catch {
      // index doesn't exist yet — start empty
    }
  }

  upsert(track) {
    this.tracks.set(track.id, track);
    this.bump();
  }

  remove(id) {
    if (this.tracks.delete(id)) this.bump();
  }

  get(id) {
    return this.tracks.get(id);
  }

  all() {
    return [...this.tracks.values()];
  }

  bump() {
    this.version += 1;
    this.dirty = true;
    this.scheduleSave();
  }

  scheduleSave() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.save();
    }, 400);
    this._timer.unref?.();
  }

  save() {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(
        tmp,
        JSON.stringify({ version: this.version, savedAt: Date.now(), tracks: this.all() }),
      );
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] failed to save index:', err.message);
    }
  }
}
