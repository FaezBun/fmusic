import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import chokidar from 'chokidar';
import { AUDIO_EXT, readTags } from './tags.js';
import { trackId } from './store.js';

const ART_EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

async function walk(dir, base = dir, out = []) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      await walk(full, base, out);
    } else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) {
      out.push(path.relative(base, full));
    }
  }
  return out;
}

/**
 * Incremental scanner:
 *  - one full scan at startup (compare mtime+size, only parse new/changed files)
 *  - after that a watcher (inotify) picks up adds/changes/removals within seconds
 */
export class Scanner {
  constructor({ musicDir, dataDir, store, onUpdate = () => {} }) {
    this.musicDir = musicDir;
    this.artDir = path.join(dataDir, 'art');
    this.store = store;
    this.onUpdate = onUpdate;
    this.scanning = false;
    this.lastScanAt = null;
    this.lastEventAt = null;
    this.pending = new Map(); // rel -> 'index' | 'remove'
    this.timer = null;
    this.watcher = null;
    this.parsed = 0;
  }

  status() {
    return {
      scanning: this.scanning,
      lastScanAt: this.lastScanAt,
      lastEventAt: this.lastEventAt,
      pending: this.pending.size,
      parsed: this.parsed,
    };
  }

  async fullScan() {
    this.scanning = true;
    const started = Date.now();
    const files = await walk(this.musicDir);
    const seen = new Set(files);
    let changed = 0;

    for (const rel of files) {
      const t = await this.indexFile(rel);
      if (t) changed += 1;
    }

    for (const t of this.store.all()) {
      if (!seen.has(t.path)) await this.removeFile(t.path);
    }

    this.scanning = false;
    this.lastScanAt = Date.now();
    console.log(
      `[scan] done: ${files.length} files (${changed} new/changed) in ${Date.now() - started}ms`,
    );
    this.store.save();
    this.onUpdate();
  }

  /** Index one file. Returns the track if new/changed, null if unchanged. */
  async indexFile(rel) {
    const full = path.join(this.musicDir, rel);
    let st;
    try {
      st = await fsp.stat(full);
    } catch {
      await this.removeFile(rel);
      return null;
    }
    if (!st.isFile()) return null;

    const id = trackId(rel);
    const prev = this.store.get(id);
    if (prev && prev.mtime === st.mtimeMs && prev.size === st.size) return null;

    let t;
    try {
      t = await readTags(full);
    } catch (err) {
      console.error(`[scan] failed to read tags ${rel}:`, err.message);
      return null;
    }

    const artExt = t.picture ? await this.writeArt(id, t.picture) : null;
    this.parsed += 1;

    const track = {
      id,
      path: rel,
      file: path.basename(rel),
      title: t.title,
      artist: t.artist,
      album: t.album,
      albumArtist: t.albumArtist,
      year: t.year,
      trackNo: t.trackNo,
      durationSec: t.durationSec,
      codec: t.codec,
      bitrate: t.bitrate,
      size: st.size,
      mtime: st.mtimeMs,
      addedAt: prev?.addedAt ?? Date.now(),
      hasArt: Boolean(artExt),
      artExt,
    };
    this.store.upsert(track);
    return track;
  }

  async removeFile(rel) {
    const id = trackId(rel);
    this.store.remove(id);
    try {
      for (const ext of Object.values(ART_EXT)) {
        await fsp.unlink(path.join(this.artDir, `${id}.${ext}`));
      }
    } catch {
      // art simply doesn't exist — fine
    }
  }

  async writeArt(id, picture) {
    const ext = ART_EXT[picture.format] ?? 'jpg';
    try {
      await fsp.mkdir(this.artDir, { recursive: true });
      await fsp.writeFile(path.join(this.artDir, `${id}.${ext}`), picture.data);
      return ext;
    } catch (err) {
      console.error('[scan] failed to save art:', err.message);
      return null;
    }
  }

  startWatching() {
    this.watcher = chokidar.watch(this.musicDir, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 200 },
    });

    const enqueue = (rel, op) => {
      const norm = path.relative(this.musicDir, rel);
      if (!norm || norm.startsWith('..')) return;
      if (!op.startsWith('remove') && !AUDIO_EXT.has(path.extname(norm).toLowerCase())) return;
      this.pending.set(norm, op.startsWith('remove') ? 'remove' : 'index');
      this.lastEventAt = Date.now();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 500);
      this.timer.unref?.();
    };

    this.watcher.on('add', (p) => enqueue(p, 'add'));
    this.watcher.on('change', (p) => enqueue(p, 'change'));
    this.watcher.on('unlink', (p) => enqueue(p, 'unlink'));
  }

  async flush() {
    if (this.pending.size === 0) return;
    const jobs = [...this.pending.entries()];
    this.pending.clear();
    let touched = false;
    for (const [rel, op] of jobs) {
      try {
        if (op === 'remove') {
          await this.removeFile(rel);
        } else {
          await this.indexFile(rel);
        }
        touched = true;
      } catch (err) {
        console.error(`[scan] failed to process ${rel}:`, err.message);
      }
    }
    if (touched) {
      this.store.save();
      this.onUpdate();
      console.log(`[scan] incremental: ${jobs.length} files updated`);
    }
  }
}
