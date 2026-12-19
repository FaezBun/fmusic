# fmusic

[![Node](https://img.shields.io/badge/Node-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](Dockerfile)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **Your music, one login away.** A self-hosted music streamer for the
> "log in and just listen" use case — no accounts to manage, no heavy UI,
> just your files, an album grid, and a player that stays out of the way.

A small, fast, self-hosted music streaming server. It scans a folder of audio
files (incrementally — new songs appear within seconds), extracts the embedded
album art, and serves a single-page player with albums, songs, recently added,
and playlists. One login, listen-only access: the music folder is mounted
**read-only**, so nothing can ever modify your library.

Built to replace Navidrome on my own server after the UI started feeling slow
for what I actually needed, with keyboard shortcuts taken straight from my
`cmus.conf`.

## Why fmusic?

I keep my music on my own server and used to stream it with Navidrome. It works
well, but the UI felt slow for what I actually do: log in, find a song, press
play. I also kept reaching for my cmus muscle memory — `space` to pause, `m`/`n`
to nudge the seek, `Shift+D` for the next track — and none of the web players
had it.

So I built the smallest thing that does exactly what I want: a login page, an
album grid with real embedded artwork, a proper player bar at the bottom of the
screen, and the cmus keybindings. Everything else — playlists, shuffle modes,
a mobile layout that behaves — grew out of actually using it every day.

Pushing this repository to GitHub is intentionally left to me.

## Features

- **Login page**, single user, 1-year sessions (remembered across restarts and
  redeploys; username is case-insensitive).
- **Listen only** — the music folder is mounted read-only in Docker, so the app
  physically cannot modify your files.
- **Incremental scanning** — one full scan at startup, then an inotify watcher
  picks up added/changed/removed files within seconds. A restart rescans 344
  files in ~15ms using the persisted index.
- **Album art** extracted from embedded tags and cached on disk.
- **Albums, Songs, Recently Added, Playlists** — with live search.
- **Playlists** — create, rename, add/remove tracks, shuffle; stored on the
  server so every device sees the same lists.
- **Four play modes** — follow list, repeat all, repeat one, shuffle all.
  `next` always finds you a *different* song, even out of a 1-track queue.
- **cmus keyboard shortcuts** — `space`, `m`/`n` (seek ±5s), `Shift+S`/`Shift+D`,
  `Alt+S`/`Alt+D`, `-`/`=` volume, `/` search.
- **Range streaming** — accurate seek/rewind without downloading the whole file.
- **Mobile layout** — static 4-tab navbar, mini player at the bottom
  (rewind · play/pause · forward · next), a floating button that opens the full
  Now Playing screen, and volume that actually works on iOS (via Web Audio,
  since Safari locks `audio.volume`).
- **Media Session** integration — media keys and lockscreen controls with
  artwork, even when the tab is in the background.
- **Auto-refresh** — the UI updates the moment new songs land in the folder
  (server-sent events, no polling lag).
- No build step. Vanilla JS frontend, ~700 lines of server code.

## Requirements

- **Docker + Docker Compose** (recommended), or **Node.js 24+** to run bare.
- A folder of audio files: `flac`, `mp3`, `m4a`, `aac`, `ogg`, `opus`, `wav`.

## Getting started

### Docker

```bash
git clone https://github.com/FaezBun/fmusic.git
cd fmusic

# 1. Set your credentials.
cp .env.example .env
$EDITOR .env          # AUTH_USER / AUTH_PASSWORD

# 2. Point it at your music (edit docker-compose.yml), then build + start.
docker compose up -d --build
```

Open `http://localhost:3210`, log in, and you are done.

The compose file mounts the music folder **read-only** and keeps the index,
art cache, and playlists in `./data`:

```yaml
volumes:
  - /path/to/your/Music:/music:ro   # read-only, always
  - ./data:/data
```

Notes:

- Bind-mounting `./data`? Make it writable by the container user:
  `chown -R 1000:1000 ./data`.
- The image runs as a non-root user and has a Docker healthcheck on
  `/api/health`.
- Changing `.env` only needs `docker compose up -d` (no rebuild).

### Local development

```bash
npm install
MUSIC_DIR=/path/to/Music DATA_DIR=./data AUTH_PASSWORD=dev npm start
```

`npm run dev` auto-restarts on file changes.

## Keyboard shortcuts

Taken from my [`cmus.conf`](https://github.com/FaezBun/mydotfiles/blob/main/cmus.conf):

| Key | Action |
| --- | --- |
| `space` | play / pause |
| `m` / `n` | seek forward / rewind 5s |
| `Shift+S` / `Alt+S` | previous track |
| `Shift+D` / `Alt+D` | next track |
| `-` / `=` | volume down / up |
| `/` | focus search |
| `Esc` | close the Now Playing screen |

Note: browsers reserve `Alt+D` for the address bar, so `Shift+D` is the
reliable one on desktop. If you use OS-level global shortcuts, mapping them to
media keys works even in the background (via Media Session).

## Web UI

Three tabs and a player: **Albums** (grid with artwork), **Songs**, **Recently
Added**, and **Playlists**. The player bar is fixed to the bottom of the screen
at every zoom level, with the album art and track name beside the controls.

On phones the sidebar becomes a static 4-tab navbar at the top, the player
becomes a mini bar (rewind · play/pause · forward · next), and a floating round
button opens the full Now Playing screen with everything on it. Long-press
nothing, scroll nowhere — every control is one tap away.

Every track row has a **＋** button to add the song to a playlist, and playlist
rows have **×** to remove it again.

## Playlists

- Create from the Playlists tab (or inline from the "Add to playlist" dialog).
- Stored server-side in `data/playlists.json` — same lists on every device.
- Tracks that disappear from the library drop out of playlists automatically,
  and duplicates are impossible (adding the same song twice is a no-op).

## Data layout

```text
data/
  index.json         track index (incremental scan state)
  playlists.json     playlists (ids point into the index)
  art/               cached album art, one file per track
  .session-secret    HMAC secret for login sessions (auto-generated)
```

`index.json` and `art/` are pure cache — delete them and they are rebuilt on
the next scan. `playlists.json` is the only file worth backing up.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AUTH_USER` | `admin` | Login username (case-insensitive, comma-separated for several) |
| `AUTH_PASSWORD` | *(generated)* | Login password — always set this |
| `MUSIC_DIR` | `/music` | Folder scanned for audio files |
| `DATA_DIR` | `/data` | Index, art cache, playlists, session secret |
| `PORT` | `3210` | HTTP port |
| `SESSION_SECRET` | *(auto)* | HMAC secret; persisted to `data/.session-secret` if unset |
| `TZ` | `Asia/Kuala_Lumpur` | Container timezone |

## API

Everything except `/api/health` and `/api/login` requires the session cookie.

| Method | Path | Function |
| --- | --- | --- |
| `POST` | `/api/login` | log in → 1-year session cookie |
| `POST` | `/api/logout` | log out |
| `GET` | `/api/me` | check the session |
| `GET` | `/api/albums` | list albums |
| `GET` | `/api/albums/:key/tracks` | tracks in an album |
| `GET` | `/api/songs` | all songs |
| `GET` | `/api/recent` | recently added |
| `GET` | `/api/playlists` | list playlists |
| `POST` | `/api/playlists` | create a playlist |
| `GET` | `/api/playlists/:id` | playlist with tracks |
| `POST` | `/api/playlists/:id/tracks` | add a track |
| `DELETE` | `/api/playlists/:id/tracks/:trackId` | remove a track |
| `POST` | `/api/playlists/:id/rename` | rename a playlist |
| `DELETE` | `/api/playlists/:id` | delete a playlist |
| `GET` | `/api/art/:id` | album art (cached) |
| `GET` | `/api/stream/:id` | stream audio (HTTP Range) |
| `GET` | `/api/events` | SSE — library change events |
| `GET` | `/api/health` | status + library version |

## How it works

- **Scanning** — at startup every file is compared against the index by
  `mtime + size`; only new or changed files get their tags read. After that a
  `chokidar` watcher (inotify) handles adds/changes/removals and the UI is
  pushed an SSE event immediately.
- **Tags** — `music-metadata` reads title/artist/album/year/track number and
  the embedded cover. Files without tags fall back to filename parsing
  (`00 - Artist - Title.flac`), with leading track numbers stripped.
- **Streaming** — plain `fs.createReadStream` with proper `206 Partial Content`
  responses, so seeking is instant and nothing is buffered whole.
- **Sessions** — stateless HMAC-signed cookies (`expiry.signature`), so a
  restart or redeploy never logs anyone out as long as `data/.session-secret`
  survives.
- **Volume on iOS** — Safari locks `HTMLMediaElement.volume`; the slider drives
  a Web Audio `GainNode` instead (created on first user gesture, as iOS
  requires).

## Development

```bash
npm install
node --check server/index.js   # syntax
npm start                      # run
```

Structure:

```text
server/
  index.js       express: auth, API, Range streaming, SSE, static SPA
  scanner.js     incremental scanning + inotify watcher
  tags.js        tag reading + filename fallback
  store.js       atomic JSON track index
  playlists.js   atomic JSON playlists
  auth.js        login + HMAC sessions
public/
  index.html, app.js, style.css   single-page frontend, no build step
```

## Deployment

Runs behind any reverse proxy as-is. For HTTPS, terminate TLS in nginx/caddy
and keep the container on localhost:

```yaml
ports:
  - "127.0.0.1:3210:3210"
```

Sessions work the same over HTTPS; the cookie is `HttpOnly` + `SameSite=Lax`.

## License

[MIT](LICENSE)
