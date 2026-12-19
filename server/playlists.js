import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Playlist disimpan sebagai JSON atomik dalam data dir. Track dirujuk ikut id. */
export class Playlists {
  constructor(file) {
    this.file = file;
    this.playlists = [];
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.playlists = Array.isArray(raw.playlists) ? raw.playlists : [];
    } catch {
      this.playlists = [];
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ playlists: this.playlists }, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[playlists] failed to save:', err.message);
    }
  }

  all() {
    return this.playlists;
  }

  get(id) {
    return this.playlists.find((p) => p.id === id) ?? null;
  }

  create(name) {
    const clean = String(name ?? '').trim().slice(0, 80);
    const p = {
      id: crypto.randomBytes(6).toString('hex'),
      name: clean || 'New playlist',
      createdAt: Date.now(),
      tracks: [],
    };
    this.playlists.push(p);
    this.save();
    return p;
  }

  rename(id, name) {
    const p = this.get(id);
    if (!p) return null;
    const clean = String(name ?? '').trim().slice(0, 80);
    if (clean) p.name = clean;
    this.save();
    return p;
  }

  remove(id) {
    const before = this.playlists.length;
    this.playlists = this.playlists.filter((p) => p.id !== id);
    const ok = this.playlists.length < before;
    if (ok) this.save();
    return ok;
  }

  addTrack(id, trackId) {
    const p = this.get(id);
    if (!p) return null;
    if (!p.tracks.includes(trackId)) p.tracks.push(trackId);
    this.save();
    return p;
  }

  removeTrack(id, trackId) {
    const p = this.get(id);
    if (!p) return null;
    p.tracks = p.tracks.filter((t) => t !== trackId);
    this.save();
    return p;
  }
}
