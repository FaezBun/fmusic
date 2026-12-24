# fmusic Version History

## Update 1.0.1

24/12/2026

### Changes

- GNOME global media keys now control fmusic: the player registers as a full
  MPRIS player on the session bus — playback state (`playing`/`paused`),
  position state, and every action handler (play, pause, stop, previous, next,
  seek ±5s, seekto) registered as soon as the tab opens. `Alt+Shift+D` and
  `Alt+Shift+S` work whether fmusic is focused or sitting in the background.
- Media Session: the lockscreen/media widget can now scrub through a track
  (seekto + position state) in addition to play/pause/next/previous.

## Update 1.0.0

19/12/2026

### Changes

- Initial release: self-hosted music streaming, single user, listen-only
  (music folder mounted read-only).
- Login page with 1-year HMAC sessions that survive restarts and redeploys;
  case-insensitive usernames (`dengar` and `Dengar` both work).
- Incremental scanning: one full scan at startup (mtime + size comparison),
  then an inotify watcher picks up adds/changes/removals within seconds and
  pushes SSE events so the UI refreshes instantly.
- Album art extracted from embedded tags and cached in `data/art`.
- Views: Albums (grid), Songs, Recently Added, Playlists — with live search.
- Playlists: create, rename, add/remove tracks, delete; stored server-side so
  every device sees the same lists. Track rows have a ＋ button to add to a
  playlist.
- Four play modes: follow list, repeat all, repeat one, shuffle all. `next`
  always plays a different song — even out of a 1-track queue it continues
  from the full library.
- Player bar fixed to the bottom at every zoom level (it used to be pushed
  off-screen by tall content), sized in `rem` so it scales with browser zoom.
- Mobile layout: static 4-tab navbar at the top, mini player (rewind ·
  play/pause · forward · next), floating round button opening the full Now
  Playing screen. Long content wraps inside its box — no horizontal scrolling.
- Volume slider works on iOS: Safari locks `audio.volume`, so the slider drives
  a Web Audio GainNode created on first user gesture. Also fixed the Safari
  drag-cancel bug from rewriting the slider value mid-drag.
- cmus keyboard shortcuts from `cmus.conf`: `space`, `m`/`n` (seek ±5s),
  `Shift+S`/`Shift+D`, `Alt+S`/`Alt+D`, `-`/`=` volume, `/` search.
- Range streaming (`206 Partial Content`) for accurate seek/rewind.
- Media Session: media keys and lockscreen controls with artwork.
- Theme: accent `#089E7B`, background `#6D778F`, with a lighter tint for
  accent text so it stays readable on the grey-blue panels.
- Static assets served with `max-age=0` + ETag, so updates show up on a normal
  refresh instead of an hour later.
