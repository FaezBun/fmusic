/* fmusic — frontend */
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const HTML_ESC = {
  '&': '\u0026amp;',
  '<': '\u0026lt;',
  '>': '\u0026gt;',
  '"': '\u0026quot;',
  "'": '\u0026#39;',
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => HTML_ESC[c]);

const fmtTime = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

const fmtLong = (sec) => {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};

const fmtAgo = (ts) => {
  const d = Date.now() - ts;
  const day = 86400000;
  if (d < 3600000) return 'just now';
  if (d < day) return `${Math.floor(d / 3600000)}h ago`;
  if (d < 30 * day) return `${Math.floor(d / day)}d ago`;
  return new Date(ts).toLocaleDateString();
};

const shuffleArr = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// ---------- api ----------
async function api(url, opts = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401) {
    showLogin();
    throw new Error('unauthorized');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

// ---------- state ----------
const state = {
  view: 'albums',
  albums: [],
  songs: [],
  recent: [],
  playlists: [],
  playlistId: null,
  playlistName: '',
  playlistTracks: [],
  pendingAdd: null,
  albumTracks: [],
  albumKey: null,
  albumName: '',
  query: '',
  libVersion: 0,
  renderedList: [],
};

const player = {
  audio: new Audio(),
  queue: [],
  context: null,
  index: -1,
  // one exclusive mode: follow list / repeat all / repeat one / shuffle all
  mode: 'list',
  seeking: false,
};
player.audio.preload = 'auto';

const current = () => player.queue[player.index] ?? null;

// ---------- volume: guna GainNode (iOS kunci audio.volume), fallback audio.volume ----------
const volumeControl = (() => {
  let ctx = null;
  let gain = null;
  function ensure() {
    if (gain) return gain;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const src = ctx.createMediaElementSource(player.audio);
      gain = ctx.createGain();
      src.connect(gain);
      gain.connect(ctx.destination);
    } catch {
      gain = null;
    }
    return gain;
  }
  return {
    set(v, userGesture = false) {
      const g = (userGesture || gain) ? ensure() : null;
      if (g) {
        this.resume();
        g.gain.value = v;
        player.audio.volume = 1;
      } else {
        player.audio.volume = v;
      }
    },
    resume() {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    },
  };
})();

let currentVolume = 0.8;
let lastVolume = 0.8;

// ---------- auth / login ----------
function showLogin() {
  $('#appView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
  try {
    const lastUser = localStorage.getItem('km:user');
    if (lastUser && !$('#loginUser').value) $('#loginUser').value = lastUser;
  } catch {}
  ($('#loginUser').value ? $('#loginPass') : $('#loginUser')).focus();
}

function showApp() {
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#loginError');
  errBox.classList.add('hidden');
  try {
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        user: $('#loginUser').value.trim(),
        password: $('#loginPass').value,
      }),
    });
    $('#loginPass').value = '';
    try { localStorage.setItem('km:user', $('#loginUser').value.trim()); } catch {}
    await boot();
  } catch {
    errBox.textContent = 'Wrong username or password';
    errBox.classList.remove('hidden');
  }
});

$$('[data-logout]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch {}
    location.reload();
  });
});

// ---------- data ----------
async function refreshLibrary(silent = false) {
  const [albums, songs, recent, pls, health] = await Promise.all([
    api('/api/albums'),
    api('/api/songs'),
    api('/api/recent?limit=120'),
    api('/api/playlists'),
    api('/api/health'),
  ]);
  state.albums = albums;
  state.songs = songs;
  state.recent = recent;
  state.playlists = pls;
  state.libVersion = health.version;
  if (state.view === 'album-detail' && state.albumKey) {
    try {
      state.albumTracks = await api(`/api/albums/${state.albumKey}/tracks`);
    } catch {}
  }
  if (state.view === 'playlist-detail' && state.playlistId) {
    try {
      const p = await api(`/api/playlists/${state.playlistId}`);
      state.playlistTracks = p.tracks;
      state.playlistName = p.name;
    } catch {}
  }
  renderStats(health);
  if (!silent) renderView();
}

function renderStats(health) {
  const artists = new Set(state.songs.map((t) => t.artist)).size;
  $('#libStats').innerHTML =
    `${esc(state.songs.length)} songs · ${esc(state.albums.length)} albums<br>${esc(artists)} artists`;
}

async function libraryChanged(msg = 'Library updated') {
  await refreshLibrary(true);
  renderView();
  highlightCurrentRow();
  toast(msg);
}

// ---------- SSE: refresh instantly when new songs land in the folder ----------
function connectEvents() {
  if (!window.EventSource) return;
  const es = new EventSource('/api/events');
  es.onmessage = async (e) => {
    try {
      const d = JSON.parse(e.data);
      if (d.version !== state.libVersion) await libraryChanged();
    } catch {}
  };
  es.onerror = () => {
    // EventSource auto-reconnects; slow polling below is a safety net
  };
}

setInterval(async () => {
  try {
    const h = await api('/api/health');
    if (h.version !== state.libVersion) await libraryChanged();
    else renderStats(h);
  } catch {}
}, 120000);

// ---------- rendering ----------
function renderView() {
  const v = $('#view');
  const q = state.query.trim().toLowerCase();

  if (state.view === 'album-detail') {
    state.renderedList = state.albumTracks.filter(
      (t) => !q || t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q),
    );
    v.innerHTML = albumDetailHTML();
    bindAlbumDetail();
    return;
  }

  if (state.view === 'albums') {
    const list = state.albums.filter(
      (a) =>
        !q ||
        a.album.toLowerCase().includes(q) ||
        a.albumArtist.toLowerCase().includes(q),
    );
    v.innerHTML = `
      <div class="view-head">
        <h2>Albums</h2><span class="count">${list.length} albums</span>
        <div class="spacer"></div>
        ${shuffleAllBtn('albums')}
      </div>
      <div class="grid">
        ${list.map((a) => `
          <div class="card" data-album="${a.key}">
            <div class="card-art">
              ${a.artId
                ? `<img loading="lazy" src="/api/art/${a.artId}" alt="">`
                : `<div class="ph">♫</div>`}
              <button class="card-play" data-play="${a.key}" title="Play album">
                <svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8V4z"/></svg>
              </button>
            </div>
            <div class="card-title">${esc(a.album)}</div>
            <div class="card-sub">${esc(a.albumArtist)}${a.year ? ' · ' + a.year : ''}</div>
          </div>`).join('')}
      </div>`;
    bindAlbumGrid();
    return;
  }

  if (state.view === 'playlists') {
    v.innerHTML = playlistsHTML();
    bindPlaylists();
    return;
  }

  if (state.view === 'playlist-detail') {
    state.renderedList = state.playlistTracks.filter(
      (t) => !q || t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q),
    );
    v.innerHTML = playlistDetailHTML();
    bindPlaylistDetail();
    return;
  }

  const list = (state.view === 'songs' ? state.songs : state.recent).filter(
    (t) =>
      !q ||
      t.title.toLowerCase().includes(q) ||
      t.artist.toLowerCase().includes(q) ||
      t.album.toLowerCase().includes(q),
  );
  state.renderedList = list;
  const label = state.view === 'songs' ? 'Songs' : 'Recently Added';
  v.innerHTML = `
    <div class="view-head">
      <h2>${label}</h2><span class="count">${list.length} songs</span>
      <div class="spacer"></div>
      ${shuffleAllBtn(state.view)}
    </div>
    ${tracksTable(list, state.view === 'recent')}`;
  bindTrackRows(list);
}

function shuffleAllBtn(view) {
  return `
    <button class="btn-ghost" data-shuffleall="${view}">
      <svg viewBox="0 0 24 24"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
      Shuffle all
    </button>`;
}

function tracksTable(list, showAdded = false, plId = null) {
  return `
    <div class="tracks">
      <div class="thead">
        <div>#</div><div>Title</div><div>Artist</div><div>Album</div><div>Time</div><div></div>
      </div>
      ${list.map((t, i) => `
        <div class="trow ${current()?.id === t.id ? 'playing' : ''}" data-i="${i}">
          <div class="t-num">
            <span class="num">${i + 1}</span>
            <svg class="hover-play" viewBox="0 0 24 24"><path d="M6 4l14 8-14 8V4z"/></svg>
          </div>
          <div>
            <div class="t-title">${esc(t.title)}</div>
            <div class="t-sub">${esc(t.artist)} · ${esc(t.album)}</div>
          </div>
          <div class="t-cell t-artist">${esc(t.artist)}</div>
          <div class="t-cell t-album">${esc(t.album)}${showAdded ? ` · <span title="${new Date(t.addedAt).toLocaleString()}">${fmtAgo(t.addedAt)}</span>` : ''}</div>
          <div class="t-dur">${fmtTime(t.durationSec)}</div>
          <div class="t-actions">
            ${plId ? `<button class="row-btn" data-remove="${t.id}" title="Remove from playlist">×</button>` : ''}
            <button class="row-btn" data-add="${t.id}" title="Add to playlist">＋</button>
          </div>
        </div>`).join('')}
    </div>`;
}

function albumDetailHTML() {
  const list = state.renderedList;
  const a = state.albums.find((x) => x.key === state.albumKey);
  const total = state.albumTracks.reduce((s, t) => s + (t.durationSec ?? 0), 0);
  return `
    <button class="back-link" id="backBtn">← back</button>
    <div class="album-hero">
      <div class="hero-art">
        ${a?.artId ? `<img src="/api/art/${a.artId}" alt="">` : `<div class="ph">♫</div>`}
      </div>
      <div class="hero-info">
        <h1>${esc(state.albumName)}</h1>
        <div class="hero-sub">
          ${esc(a?.albumArtist ?? '')}${a?.year ? ' · ' + a.year : ''} ·
          ${state.albumTracks.length} songs · ${fmtLong(total)}
        </div>
        <div class="hero-actions">
          <button class="btn-primary" id="playAlbum">▶ Play</button>
          <button class="btn-ghost" id="shuffleAlbum">
            <svg viewBox="0 0 24 24"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
            Shuffle
          </button>
        </div>
      </div>
    </div>
    ${tracksTable(list)}`;
}

function bindAlbumGrid() {
  $$('.card').forEach((card) => {
    card.addEventListener('click', () => openAlbum(card.dataset.album));
  });
  $$('.card-play').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const tracks = await api(`/api/albums/${btn.dataset.play}/tracks`);
      playContext(tracks, 0, 'album');
    });
  });
  bindShuffleAll();
}

async function openAlbum(key) {
  const a = state.albums.find((x) => x.key === key);
  state.albumKey = key;
  state.albumName = a?.album ?? '';
  state.albumTracks = await api(`/api/albums/${key}/tracks`);
  state.view = 'album-detail';
  renderView();
  $('#view').scrollTop = 0;
}

function bindAlbumDetail() {
  $('#backBtn')?.addEventListener('click', () => {
    state.view = 'albums';
    renderView();
  });
  $('#playAlbum')?.addEventListener('click', () => playContext(state.albumTracks, 0, 'album'));
  $('#shuffleAlbum')?.addEventListener('click', () => {
    player.mode = 'shuffle';
    syncModeUI();
    playContext(shuffleArr(state.albumTracks), 0, 'album');
  });
  bindTrackRows(state.renderedList);
}

function bindTrackRows(list, plId = null) {
  $$('.trow').forEach((row) => {
    row.addEventListener('click', () => {
      const t = list[Number(row.dataset.i)];
      if (current()?.id === t.id) {
        togglePlay();
      } else {
        playContext(list, Number(row.dataset.i), state.view);
      }
    });
  });
  $$('[data-add]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAddModal(btn.dataset.add);
    });
  });
  $$('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!plId) return;
      try {
        await api(`/api/playlists/${plId}/tracks/${btn.dataset.remove}`, { method: 'DELETE' });
        toast('Removed from playlist');
        await refreshLibrary(true);
        if (state.view === 'playlist-detail') await openPlaylist(plId);
        else renderView();
      } catch {}
    });
  });
  bindShuffleAll();
}

function bindShuffleAll() {
  $$('[data-shuffleall]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const src =
        btn.dataset.shuffleall === 'recent' ? state.recent : state.songs;
      const pool = src.length ? src : state.songs;
      player.mode = 'shuffle';
      syncModeUI();
      playContext(shuffleArr(pool), 0, 'shuffle-all');
    });
  });
}

// ---------- playlists ----------
function playlistsHTML() {
  return `
    <div class="view-head">
      <h2>Playlists</h2><span class="count">${state.playlists.length} playlists</span>
    </div>
    <button class="btn-primary create-pl-btn" id="createPlBtn">＋ Create playlist</button>
    <div class="pl-list">
      ${state.playlists.length === 0
        ? `<div class="empty">No playlists yet — create one above</div>`
        : state.playlists.map((p) => `
          <div class="pl-row" data-pl="${p.id}">
            <div class="pl-cover">${p.artId ? `<img loading="lazy" src="/api/art/${p.artId}" alt="">` : `<div class="ph">♫</div>`}</div>
            <div class="pl-info">
              <div class="pl-name">${esc(p.name)}</div>
              <div class="pl-sub">${p.trackCount} songs · ${fmtLong(p.durationSec)}</div>
            </div>
            <svg class="pl-chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>
          </div>`).join('')}
    </div>`;
}

function bindPlaylists() {
  $('#createPlBtn')?.addEventListener('click', () => openCreateModal());
  $$('.pl-row').forEach((row) => {
    row.addEventListener('click', () => openPlaylist(row.dataset.pl));
  });
}

async function openPlaylist(id) {
  try {
    const p = await api(`/api/playlists/${id}`);
    state.playlistId = p.id;
    state.playlistName = p.name;
    state.playlistTracks = p.tracks;
    state.view = 'playlist-detail';
    renderView();
    $('#view').scrollTop = 0;
  } catch {}
}

function playlistDetailHTML() {
  const list = state.renderedList;
  const total = state.playlistTracks.reduce((s, t) => s + (t.durationSec ?? 0), 0);
  const cover = state.playlistTracks.find((t) => t.hasArt);
  return `
    <button class="back-link" id="backToPlaylists">← back</button>
    <div class="album-hero">
      <div class="hero-art">
        ${cover ? `<img src="/api/art/${cover.id}" alt="">` : `<div class="ph">♫</div>`}
      </div>
      <div class="hero-info">
        <h1>${esc(state.playlistName)}</h1>
        <div class="hero-sub">${state.playlistTracks.length} songs · ${fmtLong(total)}</div>
        <div class="hero-actions">
          <button class="btn-primary" id="playPl">▶ Play</button>
          <button class="btn-ghost" id="shufflePl">
            <svg viewBox="0 0 24 24"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
            Shuffle
          </button>
          <button class="btn-ghost danger" id="delPl">Delete</button>
        </div>
      </div>
    </div>
    ${tracksTable(list, false, state.playlistId)}`;
}

function bindPlaylistDetail() {
  $('#backToPlaylists')?.addEventListener('click', () => {
    state.view = 'playlists';
    renderView();
  });
  $('#playPl')?.addEventListener('click', () => playContext(state.playlistTracks, 0, 'playlist'));
  $('#shufflePl')?.addEventListener('click', () => {
    player.mode = 'shuffle';
    syncModeUI();
    playContext(shuffleArr(state.playlistTracks), 0, 'playlist');
  });
  $('#delPl')?.addEventListener('click', async () => {
    if (!confirm('Delete this playlist?')) return;
    try {
      await api(`/api/playlists/${state.playlistId}`, { method: 'DELETE' });
      toast('Playlist deleted');
      state.view = 'playlists';
      await refreshLibrary(true);
      renderView();
    } catch {}
  });
  bindTrackRows(state.renderedList, state.playlistId);
}

// ---------- modal: create playlist / add to playlist ----------
function openCreateModal() {
  $('#plModalTitle').textContent = 'Create playlist';
  $('#plModalInput').classList.remove('hidden');
  $('#plModalInput').value = '';
  $('#plModalOk').classList.remove('hidden');
  $('#plModalOk').textContent = 'Create';
  $('#plModalList').innerHTML = '';
  $('#plModal').classList.remove('hidden');
  setTimeout(() => $('#plModalInput').focus(), 30);
}

function openAddModal(trackId) {
  state.pendingAdd = trackId;
  $('#plModalTitle').textContent = 'Add to playlist';
  $('#plModalInput').classList.add('hidden');
  $('#plModalOk').classList.add('hidden');
  $('#plModalList').innerHTML = `
    <button class="modal-item accent" data-newpl>＋ New playlist</button>
    ${state.playlists.map((p) => `<button class="modal-item" data-pladd="${p.id}">${esc(p.name)}</button>`).join('')}`;
  $('#plModal').classList.remove('hidden');
}

function closePlModal() {
  $('#plModal').classList.add('hidden');
  state.pendingAdd = null;
}

$('#plModalCancel').addEventListener('click', closePlModal);
$('#plModal').addEventListener('click', (e) => {
  if (e.target.id === 'plModal') closePlModal();
});

$('#plModalInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#plModalOk').click();
  } else if (e.key === 'Escape') {
    closePlModal();
  }
});

$('#plModalOk').addEventListener('click', async () => {
  const name = $('#plModalInput').value.trim() || 'New playlist';
  try {
    const p = await api('/api/playlists', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    const pending = state.pendingAdd;
    if (pending) {
      await api(`/api/playlists/${p.id}/tracks`, {
        method: 'POST',
        body: JSON.stringify({ trackId: pending }),
      });
      toast(`Added to ${p.name}`);
      state.pendingAdd = null;
      closePlModal();
      await refreshLibrary(true);
      renderView();
    } else {
      toast('Playlist created');
      closePlModal();
      await refreshLibrary(true);
      await openPlaylist(p.id);
    }
  } catch {}
});

$('#plModalList').addEventListener('click', async (e) => {
  if (e.target.closest('[data-newpl]')) {
    openCreateModal();
    return;
  }
  const item = e.target.closest('[data-pladd]');
  if (item && state.pendingAdd) {
    try {
      await api(`/api/playlists/${item.dataset.pladd}/tracks`, {
        method: 'POST',
        body: JSON.stringify({ trackId: state.pendingAdd }),
      });
      toast('Added to playlist');
      state.pendingAdd = null;
      closePlModal();
      await refreshLibrary(true);
      renderView();
    } catch {}
  }
});

function highlightCurrentRow() {
  const t = current();
  $$('.trow').forEach((row) => row.classList.remove('playing'));
  if (!t) return;
  const arr = state.renderedList ?? [];
  $$('.trow').forEach((row) => {
    const item = arr[Number(row.dataset.i)];
    if (item && item.id === t.id) row.classList.add('playing');
  });
}

// ---------- player ----------
function playContext(tracks, startIndex, label) {
  if (!tracks.length) return toast('No songs');
  player.context = { label, tracks };
  if (player.mode === 'shuffle' && label !== 'shuffle-all') {
    const picked = tracks[startIndex];
    const rest = shuffleArr(tracks).filter((x) => x.id !== picked.id);
    player.queue = [picked, ...rest];
    player.index = 0;
  } else {
    player.queue = tracks;
    player.index = startIndex;
  }
  loadCurrent(true);
}

function loadCurrent(autoplay) {
  const t = current();
  if (!t) return;
  player.audio.src = `/api/stream/${t.id}`;
  if (autoplay) player.audio.play().catch(() => {});
  updateNowPlaying();
  updateMediaSession();
  saveState();
  highlightCurrentRow();
}

function updateNowPlaying() {
  const t = current();
  const title = t ? t.title : '—';
  const artist = t ? `${t.artist}${t.album ? ' · ' + t.album : ''}` : 'choose a song to start';
  $('#plTitle').textContent = title;
  $('#plArtist').textContent = artist;
  $('#npTitle').textContent = title;
  $('#npArtist').textContent = artist;

  const setArt = (imgSel, phSel) => {
    const img = $(imgSel);
    const ph = $(phSel);
    if (t?.hasArt) {
      img.src = `/api/art/${t.id}`;
      img.classList.add('on');
      ph.style.display = 'none';
    } else {
      img.removeAttribute('src');
      img.classList.remove('on');
      ph.style.display = '';
    }
  };
  setArt('#plArt', '#plArtPh');
  setArt('#npArt', '#npArtPh');

  // round FAB (mobile): always visible, filled with album art when a track plays
  const fab = $('#fab');
  const fabImg = $('#fabArt');
  const fabPh = $('#fabPh');
  fab.classList.remove('hidden');
  if (t?.hasArt) {
    fabImg.src = `/api/art/${t.id}`;
    fabImg.classList.add('on');
    fabPh.style.display = 'none';
  } else {
    fabImg.removeAttribute('src');
    fabImg.classList.remove('on');
    fabPh.style.display = '';
  }
}

function togglePlay() {
  const a = player.audio;
  volumeControl.resume();
  if (!current()) {
    if (state.songs.length) playContext(state.songs, 0, 'songs');
    return;
  }
  if (a.paused) a.play().catch(() => {});
  else a.pause();
}

// pool untuk shuffle: kalau queue/context terlalu kecil (contoh album 1 lagu),
// guna library penuh supaya next tak ulang lagu sama
function shufflePool() {
  const t = player.context?.tracks ?? [];
  if (t.length > 1) return t;
  if (state.songs.length > 1) return state.songs;
  return t.length ? t : player.queue;
}

function nextTrack(auto = false) {
  if (!player.queue.length) return;
  // repeat-one: hanya untuk lagu habis sendiri. Next ditekan = lagu lain.
  if (auto && player.mode === 'repeat-one') {
    player.audio.currentTime = 0;
    player.audio.play().catch(() => {});
    return;
  }

  let i = player.index + 1;

  if (i >= player.queue.length) {
    const lib = state.songs.length > 1 ? state.songs : null;

    if (player.mode === 'shuffle') {
      // shuffle all: reshuffle dan teruskan, elak lagu sama di depan
      const pool = shufflePool();
      player.queue = shuffleArr(pool);
      player.context = { label: 'shuffle-all', tracks: pool };
      const cur = current();
      if (cur && player.queue.length > 1 && player.queue[0].id === cur.id) {
        player.queue.push(player.queue.shift());
      }
      i = 0;
    } else if (!auto && lib) {
      // next ditekan sendiri pada hujung queue -> sambung dari library penuh
      const pos = lib.findIndex((t) => t.id === current()?.id);
      player.queue = lib;
      player.context = { label: 'songs', tracks: lib };
      i = (pos + 1) % lib.length;
    } else if (player.mode === 'repeat-all' || player.mode === 'repeat-one') {
      i = 0;
    } else if (auto) {
      // follow list + lagu dah habis: berhenti
      player.audio.pause();
      player.audio.currentTime = 0;
      return;
    } else {
      i = 0;
    }
  }

  player.index = i;
  loadCurrent(true);
}

function prevTrack() {
  if (!player.queue.length) return;
  if (player.audio.currentTime > 3) {
    player.audio.currentTime = 0;
    return;
  }
  let i = player.index - 1;
  if (i < 0) i = player.mode === 'list' ? 0 : player.queue.length - 1;
  player.index = i;
  loadCurrent(true);
}

function setVolume(v, userGesture = false) {
  v = Math.min(1, Math.max(0, v));
  currentVolume = v;
  if (v > 0) lastVolume = v;
  volumeControl.set(v, userGesture);
  $$('.js-vol').forEach((el) => {
    // jangan tulis semula nilai pada slider yang sedang diseret (Safari batal drag)
    if (document.activeElement !== el) el.value = String(Math.round(v * 100));
  });
  $$('.js-mute').forEach((el) => el.classList.toggle('on', v === 0));
}

// ---------- audio events ----------
player.audio.addEventListener('timeupdate', () => {
  const a = player.audio;
  if (player.seeking) return;
  const dur = a.duration || current()?.durationSec || 0;
  $$('.tCur').forEach((el) => { el.textContent = fmtTime(a.currentTime); });
  $$('.tDur').forEach((el) => { el.textContent = fmtTime(dur); });
  const pct = dur ? (a.currentTime / dur) * 100 : 0;
  $$('.seek').forEach((el) => { el.value = Math.round(pct * 10); });
  const bar = $('#mProgBar');
  if (bar) bar.style.width = pct + '%';
  if (Math.floor(a.currentTime) !== lastPosSec) {
    lastPosSec = Math.floor(a.currentTime);
    updateMediaPosition();
  }
});
player.audio.addEventListener('loadedmetadata', () => {
  $$('.tDur').forEach((el) => { el.textContent = fmtTime(player.audio.duration); });
});
player.audio.addEventListener('play', () => {
  document.body.classList.add('is-playing');
  setMediaPlaybackState('playing');
  volumeControl.resume();
});
player.audio.addEventListener('pause', () => {
  document.body.classList.remove('is-playing');
  setMediaPlaybackState('paused');
  saveState();
});
player.audio.addEventListener('ended', () => {
  setMediaPlaybackState('paused');
  nextTrack(true);
});
player.audio.addEventListener('error', () => {
  if (current()) {
    toast('Failed to play — skipping');
    setTimeout(() => nextTrack(true), 600);
  }
});

// ---------- controls (bottom bar and now-playing screen alike) ----------
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const a = player.audio;
  switch (btn.dataset.act) {
    case 'play': togglePlay(); break;
    case 'next': nextTrack(false); break;
    case 'prev': prevTrack(); break;
    case 'rew': a.currentTime = Math.max(0, a.currentTime - 5); break;
    case 'fwd': a.currentTime = Math.min(a.duration || 0, a.currentTime + 5); break;
    case 'shuffle': toggleShuffle(); break;
    case 'repeat': toggleRepeat(); break;
    case 'mute':
      if (currentVolume > 0) {
        setVolume(0, true);
      } else {
        setVolume(lastVolume ?? 0.8, true);
      }
      break;
    default: break;
  }
});

function syncModeUI() {
  $$('[data-act="shuffle"]').forEach((b) => b.classList.toggle('on', player.mode === 'shuffle'));
  $$('[data-act="repeat"]').forEach((b) => {
    b.classList.toggle('on', player.mode === 'repeat-all' || player.mode === 'repeat-one');
    b.classList.toggle('repeat-one', player.mode === 'repeat-one');
  });
}

function toggleShuffle() {
  if (player.mode === 'shuffle') {
    player.mode = 'list';
    toast('Follow list order');
  } else {
    player.mode = 'shuffle';
    // susun queue ikut rawak, lagu semasa kekal di depan
    const picked = current();
    if (player.context?.tracks?.length) {
      const rest = shuffleArr(player.context.tracks).filter((x) => x.id !== picked?.id);
      player.queue = picked ? [picked, ...rest] : rest;
      player.index = 0;
    }
    toast('Shuffle all');
  }
  syncModeUI();
  saveState();
  highlightCurrentRow();
}

function toggleRepeat() {
  // follow list -> repeat all -> repeat one -> follow list (excludes shuffle)
  player.mode = player.mode === 'repeat-all' ? 'repeat-one'
    : player.mode === 'repeat-one' ? 'list'
      : 'repeat-all';
  syncModeUI();
  toast(
    player.mode === 'repeat-all' ? 'Repeat all'
      : player.mode === 'repeat-one' ? 'Repeat this track'
        : 'Follow list order',
  );
  saveState();
}

let lastPosSec = -1;

// seek slider (bottom bar + now-playing controlled in sync)
$$('.seek').forEach((el) => {
  el.addEventListener('input', () => {
    player.seeking = true;
    const a = player.audio;
    if (a.duration) {
      $$('.tCur').forEach((t) => { t.textContent = fmtTime((el.value / 1000) * a.duration); });
    }
  });
  el.addEventListener('change', () => {
    const a = player.audio;
    if (a.duration) a.currentTime = (el.value / 1000) * a.duration;
    player.seeking = false;
  });
});

$$('.js-vol').forEach((el) => {
  el.addEventListener('input', () => setVolume(el.value / 100, true));
});

// ---------- now playing screen ----------
function openNowPlaying() {
  $('#npView').classList.remove('hidden');
}
function closeNowPlaying() {
  $('#npView').classList.add('hidden');
}
$('#plNow').addEventListener('click', openNowPlaying);
$('#npClose').addEventListener('click', closeNowPlaying);
$('#fab').addEventListener('click', openNowPlaying);

// ---------- keyboard (from cmus.conf) ----------
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    if (e.key === 'Escape') document.activeElement.blur();
    return;
  }
  if (e.key === 'Escape') {
    closeNowPlaying();
    return;
  }
  const a = player.audio;
  // Alt+S / Alt+D — global-style shortcuts: previous / next song
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); prevTrack(); return; }
    if (k === 'd') { e.preventDefault(); nextTrack(false); return; }
  }
  switch (e.key) {
    case ' ': e.preventDefault(); togglePlay(); break;
    case 'm': case 'M': a.currentTime = Math.min(a.duration || 0, a.currentTime + 5); break;
    case 'n': case 'N': a.currentTime = Math.max(0, a.currentTime - 5); break;
    case '-': setVolume(currentVolume - 0.05, true); break;
    case '=': case '+': setVolume(currentVolume + 0.05, true); break;
    case 'S': prevTrack(); break;
    case 'D': nextTrack(false); break;
    case '/': e.preventDefault(); $('#search').focus(); break;
    default: break;
  }
});

// ---------- search ----------
$('#search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderView();
});

// ---------- nav ----------
$$('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.nav-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.view = btn.dataset.view;
    state.query = '';
    $('#search').value = '';
    renderView();
    $('#view').scrollTop = 0;
  });
});

// ---------- media session (notification / lockscreen + MPRIS global keys) ----------
function setupMediaSessionHandlers() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler('play', () => player.audio.play());
    navigator.mediaSession.setActionHandler('pause', () => player.audio.pause());
    navigator.mediaSession.setActionHandler('stop', () => player.audio.pause());
    navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack(false));
    navigator.mediaSession.setActionHandler('seekbackward', () => {
      player.audio.currentTime = Math.max(0, player.audio.currentTime - 5);
    });
    navigator.mediaSession.setActionHandler('seekforward', () => {
      player.audio.currentTime = Math.min(player.audio.duration || 0, player.audio.currentTime + 5);
    });
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (typeof details.seekTime === 'number' && Number.isFinite(player.audio.duration)) {
        player.audio.currentTime = Math.min(details.seekTime, player.audio.duration);
      }
    });
  } catch {}
}

function setMediaPlaybackState(stateStr) {
  try {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = stateStr;
  } catch {}
}

function updateMediaPosition() {
  try {
    const a = player.audio;
    if (
      'mediaSession' in navigator &&
      typeof navigator.mediaSession.setPositionState === 'function' &&
      a.duration && Number.isFinite(a.duration) && a.duration > 0
    ) {
      navigator.mediaSession.setPositionState({
        duration: a.duration,
        position: Math.min(Math.max(0, a.currentTime), a.duration),
        playbackRate: a.playbackRate || 1,
      });
    }
  } catch {}
}

async function updateMediaSession() {
  const t = current();
  if (!('mediaSession' in navigator) || !t) return;
  setupMediaSessionHandlers();
  let artwork = [];
  if (t.hasArt) {
    try {
      const res = await fetch(`/api/art/${t.id}`);
      if (res.ok) {
        artwork = [{ src: URL.createObjectURL(await res.blob()), sizes: '512x512', type: 'image/jpeg' }];
      }
    } catch {}
  }
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork,
    });
    setMediaPlaybackState(player.audio.paused ? 'paused' : 'playing');
    updateMediaPosition();
  } catch {}
}

// ---------- persist state ----------
function saveState() {
  const t = current();
  try {
    localStorage.setItem('km:state', JSON.stringify({
      trackId: t?.id ?? null,
      trackTitle: t?.title ?? null,
      trackArtist: t?.artist ?? null,
      trackAlbum: t?.album ?? null,
      hasArt: t?.hasArt ?? false,
      position: player.audio.currentTime ?? 0,
      volume: currentVolume,
      mode: player.mode,
    }));
  } catch {}
}

async function restoreState() {
  let s;
  try {
    s = JSON.parse(localStorage.getItem('km:state') ?? 'null');
  } catch {
    s = null;
  }
  if (!s) return;
  setVolume(Number.isFinite(s.volume) ? s.volume : 0.8);
  // migrate old saved format if needed
  player.mode = s.mode
    ?? (s.shuffle ? 'shuffle'
      : s.repeat === 'one' ? 'repeat-one'
        : s.repeat === 'all' ? 'repeat-all'
          : 'list');
  syncModeUI();

  if (s.trackId) {
    // rebuild the FULL queue so next/prev/shuffle cover the whole library
    const idx = state.songs.findIndex((t) => t.id === s.trackId);
    const track = idx >= 0
      ? state.songs[idx]
      : {
        id: s.trackId,
        title: s.trackTitle ?? '',
        artist: s.trackArtist ?? '',
        album: s.trackAlbum ?? '',
        hasArt: Boolean(s.hasArt),
        durationSec: 0,
      };
    if (state.songs.length) {
      if (player.mode === 'shuffle') {
        const rest = shuffleArr(state.songs).filter((t) => t.id !== track.id);
        player.queue = [track, ...rest];
        player.index = 0;
      } else {
        player.queue = state.songs;
        player.index = idx >= 0 ? idx : 0;
      }
      player.context = { label: 'songs', tracks: state.songs };
    } else {
      player.queue = [track];
      player.context = { label: 'restore', tracks: [track] };
      player.index = 0;
    }
    player.audio.src = `/api/stream/${track.id}`;
    player.audio.addEventListener('loadedmetadata', () => {
      if (s.position > 0 && s.position < (player.audio.duration ?? 0) - 2) {
        player.audio.currentTime = s.position;
      }
    }, { once: true });
    updateNowPlaying();
    updateMediaSession();
    highlightCurrentRow();
  }
}

// ---------- toast ----------
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}

// ---------- sidebar: drag-to-scroll (mouse; sentuh guna native scroll) ----------
$$('.sidebar').forEach((el) => {
  let dragging = false;
  let startY = 0;
  let startTop = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    dragging = true;
    startY = e.clientY;
    startTop = el.scrollTop;
  });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    el.scrollTop = startTop - (e.clientY - startY);
  });
  const stop = () => { dragging = false; };
  el.addEventListener('pointerup', stop);
  el.addEventListener('pointerleave', stop);
  el.addEventListener('pointercancel', stop);
});

// unlock audio context pada gesture pertama (keperluan iOS)
document.addEventListener('pointerdown', () => volumeControl.resume(), { capture: true });

// ---------- boot ----------
async function boot() {
  showApp();
  setupMediaSessionHandlers(); // daftar MPRIS awal — global keys terus fungsi
  await refreshLibrary();
  await restoreState();
  updateNowPlaying(); // FAB + player bar terus kelihatan, belum main lagu pun
  connectEvents();
}

api('/api/me')
  .then(boot)
  .catch(() => showLogin());
