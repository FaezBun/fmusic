import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Store } from './store.js';
import { Scanner } from './scanner.js';
import { createAuth, parseCookies, resolveSecret } from './auth.js';
import { Playlists } from './playlists.js';
import { MIME } from './tags.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

const PORT = Number(process.env.PORT ?? 3210);
const MUSIC_DIR = process.env.MUSIC_DIR ?? '/music';
const DATA_DIR = process.env.DATA_DIR ?? path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'art'), { recursive: true });

const AUTH_USER = process.env.AUTH_USER?.trim() || 'admin';
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || cryptoRandom();
if (!process.env.AUTH_PASSWORD) {
  console.log(`[auth] AUTH_PASSWORD not set — generated password: ${AUTH_PASSWORD}`);
}

const auth = createAuth({
  user: AUTH_USER,
  password: AUTH_PASSWORD,
  secret: resolveSecret(DATA_DIR),
});

const store = new Store(path.join(DATA_DIR, 'index.json'));
const playlists = new Playlists(path.join(DATA_DIR, 'playlists.json'));

// ---------- SSE: push events when the library changes (incremental scan) ----------
const sseClients = new Set();

function broadcastLibrary() {
  const payload = `data: ${JSON.stringify({ version: store.version, tracks: store.tracks.size })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

const scanner = new Scanner({ musicDir: MUSIC_DIR, dataDir: DATA_DIR, store, onUpdate: broadcastLibrary });

function cryptoRandom() {
  return Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 8);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

// ---------- auth ----------
function requireAuth(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  if (auth.check(cookies.km_session)) return next();
  res.status(401).json({ error: 'unauthorized' });
}

app.post('/api/login', (req, res) => {
  const { user, password } = req.body ?? {};
  if (!auth.verify(user ?? '', password ?? '')) {
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  const s = auth.issue();
  const expires = new Date(Date.now() + s.maxAge).toUTCString();
  res.setHeader(
    'Set-Cookie',
    `km_session=${s.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(s.maxAge / 1000)}; Expires=${expires}`,
  );
  res.json({ ok: true, user: String((req.body ?? {}).user ?? '') });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'km_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  if (auth.check(cookies.km_session)) return res.json({ ok: true, user: AUTH_USER });
  res.status(401).json({ error: 'unauthorized' });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, version: store.version, tracks: store.tracks.size, scan: scanner.status() });
});

app.get('/api/events', requireAuth, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('\n');
  res.write(`data: ${JSON.stringify({ version: store.version, tracks: store.tracks.size })}\n\n`);
  sseClients.add(res);
  const hb = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(hb);
      sseClients.delete(res);
    }
  }, 25000);
  req.on('close', () => {
    clearInterval(hb);
    sseClients.delete(res);
  });
});

// ---------- library ----------
const clientTrack = (t) => ({
  id: t.id,
  title: t.title,
  artist: t.artist,
  album: t.album,
  albumArtist: t.albumArtist,
  year: t.year,
  trackNo: t.trackNo,
  durationSec: t.durationSec,
  addedAt: t.addedAt,
  hasArt: t.hasArt,
});

const byArtistTitle = (a, b) =>
  (a.albumArtist || a.artist).localeCompare(b.albumArtist || b.artist) ||
  (a.album ?? '').localeCompare(b.album ?? '') ||
  (a.trackNo ?? 999) - (b.trackNo ?? 999) ||
  a.title.localeCompare(b.title);

app.get('/api/songs', requireAuth, (req, res) => {
  res.json(store.all().sort(byArtistTitle).map(clientTrack));
});

app.get('/api/recent', requireAuth, (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 120) || 120, 1000);
  const list = store.all().sort((a, b) => b.addedAt - a.addedAt).slice(0, limit);
  res.json(list.map(clientTrack));
});

app.get('/api/albums', requireAuth, (req, res) => {
  const albums = new Map();
  for (const t of store.all()) {
    const key = `${t.albumArtist}||${t.album}`;
    let a = albums.get(key);
    if (!a) {
      a = {
        key: Buffer.from(key).toString('base64url'),
        album: t.album,
        albumArtist: t.albumArtist,
        year: t.year,
        trackCount: 0,
        durationSec: 0,
        artId: null,
        addedAt: t.addedAt,
      };
      albums.set(key, a);
    }
    a.trackCount += 1;
    a.durationSec += t.durationSec ?? 0;
    if (t.hasArt && !a.artId) a.artId = t.id;
    if (t.year && (!a.year || t.year < a.year)) a.year = t.year;
    if (t.addedAt < a.addedAt) a.addedAt = t.addedAt;
  }
  const list = [...albums.values()].sort((a, b) => {
    const aa = a.albumArtist === 'Various Artists' ? 'zzz' : a.albumArtist;
    const bb = b.albumArtist === 'Various Artists' ? 'zzz' : b.albumArtist;
    return aa.localeCompare(bb) || a.album.localeCompare(b.album);
  });
  res.json(list);
});

app.get('/api/albums/:key/tracks', requireAuth, (req, res) => {
  const key = Buffer.from(req.params.key, 'base64url').toString('utf8');
  const [albumArtist, album] = key.split('||');
  const list = store
    .all()
    .filter((t) => t.albumArtist === albumArtist && t.album === album)
    .sort((a, b) => (a.trackNo ?? 999) - (b.trackNo ?? 999) || a.title.localeCompare(b.title))
    .map(clientTrack);
  if (list.length === 0) return res.status(404).json({ error: 'album not found' });
  res.json(list);
});

// ---------- playlists ----------
app.get('/api/playlists', requireAuth, (req, res) => {
  res.json(
    playlists.all().map((p) => {
      const tracks = p.tracks.map((id) => store.get(id)).filter(Boolean);
      return {
        id: p.id,
        name: p.name,
        createdAt: p.createdAt,
        trackCount: tracks.length,
        durationSec: tracks.reduce((s, t) => s + (t.durationSec ?? 0), 0),
        artId: tracks.find((t) => t.hasArt)?.id ?? null,
      };
    }),
  );
});

app.post('/api/playlists', requireAuth, (req, res) => {
  const p = playlists.create(req.body?.name);
  res.json({ id: p.id, name: p.name, createdAt: p.createdAt });
});

app.get('/api/playlists/:id', requireAuth, (req, res) => {
  const p = playlists.get(req.params.id);
  if (!p) return res.status(404).json({ error: 'playlist not found' });
  const tracks = p.tracks.map((id) => store.get(id)).filter(Boolean).map(clientTrack);
  res.json({ id: p.id, name: p.name, createdAt: p.createdAt, tracks });
});

app.post('/api/playlists/:id/tracks', requireAuth, (req, res) => {
  const trackId = String(req.body?.trackId ?? '');
  if (!store.get(trackId)) return res.status(404).json({ error: 'track not found' });
  const p = playlists.addTrack(req.params.id, trackId);
  if (!p) return res.status(404).json({ error: 'playlist not found' });
  res.json({ ok: true, trackCount: p.tracks.length });
});

app.delete('/api/playlists/:id/tracks/:trackId', requireAuth, (req, res) => {
  const p = playlists.removeTrack(req.params.id, req.params.trackId);
  if (!p) return res.status(404).json({ error: 'playlist not found' });
  res.json({ ok: true, trackCount: p.tracks.length });
});

app.post('/api/playlists/:id/rename', requireAuth, (req, res) => {
  const p = playlists.rename(req.params.id, req.body?.name);
  if (!p) return res.status(404).json({ error: 'playlist not found' });
  res.json({ ok: true, name: p.name });
});

app.delete('/api/playlists/:id', requireAuth, (req, res) => {
  res.json({ ok: playlists.remove(req.params.id) });
});

// ---------- art ----------
app.get('/api/art/:id', requireAuth, (req, res) => {
  const t = store.get(req.params.id);
  if (!t?.hasArt) return res.status(404).end();
  const file = path.join(DATA_DIR, 'art', `${t.id}.${t.artExt ?? 'jpg'}`);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(file);
});

// ---------- streaming (Range support for accurate seek/rewind) ----------
app.get('/api/stream/:id', requireAuth, (req, res) => {
  const t = store.get(req.params.id);
  if (!t) return res.status(404).end();
  const full = path.join(MUSIC_DIR, t.path);
  let size;
  try {
    size = fs.statSync(full).size;
  } catch {
    return res.status(404).end();
  }

  const mime = MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream';
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime);

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    let start = m[1] ? Number(m[1]) : 0;
    let end = m[2] ? Number(m[2]) : size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start >= size || start > end) {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    end = Math.min(end, size - 1);
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.setHeader('Content-Length', end - start + 1);
    fs.createReadStream(full, { start, end }).pipe(res);
  } else {
    res.status(200);
    res.setHeader('Content-Length', size);
    fs.createReadStream(full).pipe(res);
  }
});

// ---------- static SPA ----------
app.use(express.static(PUBLIC_DIR, { index: false, maxAge: 0, etag: true }));
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[server] error:', err);
  res.status(500).json({ error: 'server error' });
});

app.listen(PORT, () => {
  console.log(`[server] fmusic listening on :${PORT}`);
  console.log(`[server] music: ${MUSIC_DIR} | data: ${DATA_DIR}`);
  scanner
    .fullScan()
    .catch((err) => console.error('[scan] failed:', err))
    .finally(() => scanner.startWatching());
});
