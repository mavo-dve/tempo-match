'use strict';

/* ---------- utilità ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CLIENT_ID = (window.TEMPO_CONFIG && window.TEMPO_CONFIG.spotifyClientId) || '';
const REDIRECT_URI = location.origin + location.pathname;
const INVITE = (window.TEMPO_CONFIG && window.TEMPO_CONFIG.inviteContact) || '';

// Link di ricerca: funziona per tutti, senza login né API.
const spotifySearchUrl = (t) =>
  'https://open.spotify.com/search/' + encodeURIComponent(`${t.artist.name} ${t.title_short || t.title}`);

// In modalità sviluppo Spotify risponde 403 a chi non è in "User Management".
// Lo distinguiamo dal 403 "Premium required" della coda guardando il messaggio.
const isNotInvited = (e) => !!e && e.status === 403 && /not be registered|not registered|developer\.spotify\.com/i.test(e.body || '');

const state = { seed: null, matches: [], running: false, spotifyUris: new Map() };

/* ---------- Deezer (JSONP: l'API non espone CORS) ---------- */
let cbSeq = 0;
function dzRaw(path, params = {}) {
  return new Promise((resolve, reject) => {
    const name = '__dz' + Date.now().toString(36) + (++cbSeq);
    const qs = new URLSearchParams({ ...params, output: 'jsonp', callback: name });
    const s = document.createElement('script');
    const timer = setTimeout(() => { done(); reject(new Error('timeout')); }, 12000);
    function done() { clearTimeout(timer); delete window[name]; s.remove(); }
    window[name] = (data) => {
      done();
      if (data && data.error) {
        const err = new Error(data.error.message || 'Deezer error');
        err.code = data.error.code;
        reject(err);
      } else resolve(data);
    };
    s.onerror = () => { done(); reject(new Error('network')); };
    s.src = `https://api.deezer.com${path}?${qs}`;
    document.head.appendChild(s);
  });
}

// Deezer permette ~50 richieste ogni 5 s: distanziamo le partenze e ritentiamo sul codice 4 (quota).
let nextSlot = 0;
async function dz(path, params) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = Date.now();
    const wait = Math.max(0, nextSlot - now);
    nextSlot = Math.max(now, nextSlot) + 120;
    if (wait) await sleep(wait);
    try {
      return await dzRaw(path, params);
    } catch (e) {
      if (e.code === 4 || e.message === 'timeout') { await sleep(1500 * (attempt + 1)); continue; }
      throw e;
    }
  }
  throw new Error('Deezer non risponde, riprova tra poco');
}

/* ---------- logica BPM ---------- */
function tempoDistance(bpm, target, allowHalfDouble) {
  const options = [{ d: Math.abs(bpm - target), tag: '' }];
  if (allowHalfDouble) {
    options.push({ d: Math.abs(bpm * 2 - target), tag: '½×' });
    options.push({ d: Math.abs(bpm / 2 - target), tag: '2×' });
  }
  return options.reduce((a, b) => (b.d < a.d ? b : a));
}

// Chiave "artista|titolo" per riconoscere edit, remaster e doppioni dello stesso brano.
const songKey = (t) => `${t.artist.name}|${(t.title_short || t.title).replace(/\s*[([].*$/, '')}`
  .toLowerCase().replace(/[^\p{L}\p{N}|]+/gu, '');

/* ---------- ricerca brano di partenza ---------- */
let searchTimer, activeIdx = -1, lastResults = [];
$('q').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('q').value.trim();
  if (q.length < 2) { hideSuggestions(); return; }
  searchTimer = setTimeout(() => runSearch(q), 300);
});
$('q').addEventListener('keydown', (e) => {
  const items = [...$('suggestions').children];
  if (!items.length || $('suggestions').hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('active', i === activeIdx));
  } else if (e.key === 'Enter' && activeIdx >= 0) {
    e.preventDefault();
    pickSeed(lastResults[activeIdx]);
  } else if (e.key === 'Escape') hideSuggestions();
});
document.addEventListener('click', (e) => {
  const inside = e.target.closest('.search');
  document.querySelectorAll('.suggestions').forEach((ul) => { if (!inside || !inside.contains(ul)) ul.hidden = true; });
});

async function runSearch(q) {
  try {
    const res = await dz('/search', { q, limit: 8 });
    if ($('q').value.trim() !== q) return;
    lastResults = res.data || [];
    activeIdx = -1;
    const ul = $('suggestions');
    ul.innerHTML = lastResults.length
      ? lastResults.map((t, i) => `<li data-i="${i}">
          <img class="cover" src="${esc(t.album.cover_small)}" alt="">
          <div class="meta"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist.name)}</div></div></li>`).join('')
      : '<li class="muted">Nessun risultato</li>';
    ul.hidden = false;
    ul.querySelectorAll('li[data-i]').forEach((li) => li.addEventListener('click', () => pickSeed(lastResults[+li.dataset.i])));
  } catch (e) {
    console.error(e);
  }
}
function hideSuggestions() { $('suggestions').hidden = true; }

async function pickSeed(t) {
  hideSuggestions();
  $('q').value = `${t.artist.name} – ${t.title}`;
  setSeed(await dz(`/track/${t.id}`));
}

// keepBpm: se il brano non ha BPM su Deezer, mantieni l'obiettivo attuale (utile in modalità "Segui").
function setSeed(full, { keepBpm = false } = {}) {
  state.seed = full;
  $('q').value = `${full.artist.name} – ${full.title}`;
  renderSeed();
  $('controls').hidden = false;
  if (full.bpm > 0) {
    $('bpm').value = Math.round(full.bpm);
    setPulse(full.bpm);
  } else if (!keepBpm) {
    $('bpm').value = '';
    $('bpm').focus();
  }
}

function renderSeed() {
  const t = state.seed;
  const bpm = t.bpm > 0
    ? `<div class="bpm-badge">${Math.round(t.bpm)}<small>BPM</small></div>`
    : `<div class="bpm-badge" title="Deezer non ha il BPM di questo brano">?<small>BPM</small></div>`;
  $('seed').innerHTML = `<img class="cover" src="${esc(t.album.cover_medium)}" alt="">
    <div class="meta"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist.name)} · ${esc(t.album.title)}</div>
    ${t.bpm > 0 ? '' : '<div class="a">BPM non disponibile: inseriscilo a mano o usa Tap.</div>'}</div>${bpm}`;
  $('seed').hidden = false;
}

function setPulse(bpm) {
  if (bpm > 0) $('pulse').style.setProperty('--beat', (60 / bpm).toFixed(3) + 's');
}

/* ---------- controlli ---------- */
$('tol').addEventListener('input', () => { $('tolv').textContent = '±' + $('tol').value; refilter(); });
$('half').addEventListener('change', refilter);
$('bpm').addEventListener('input', () => { setPulse(+$('bpm').value); refilter(); });

let taps = [];
$('tap').addEventListener('click', () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  taps = taps.slice(-8);
  $('tap').classList.add('flash');
  setTimeout(() => $('tap').classList.remove('flash'), 100);
  if (taps.length >= 3) {
    const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    $('bpm').value = Math.round(60000 / avg);
    setPulse(+$('bpm').value);
    refilter();
  }
});

/* ---------- filtro artisti ---------- */
state.artists = [];
let artistTimer, artistIdx = -1, artistResults = [];
$('artist-q').addEventListener('input', () => {
  clearTimeout(artistTimer);
  const q = $('artist-q').value.trim();
  if (q.length < 2) { $('artist-sugg').hidden = true; return; }
  artistTimer = setTimeout(() => searchArtists(q), 300);
});
$('artist-q').addEventListener('keydown', (e) => {
  const ul = $('artist-sugg');
  const items = [...ul.querySelectorAll('li[data-i]')];
  if (e.key === 'Backspace' && !$('artist-q').value && state.artists.length) { removeArtist(state.artists.at(-1).id); return; }
  if (!items.length || ul.hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    artistIdx = (artistIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('active', i === artistIdx));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    addArtist(artistResults[Math.max(0, artistIdx)]);
  } else if (e.key === 'Escape') ul.hidden = true;
});

async function searchArtists(q) {
  try {
    const res = await dz('/search/artist', { q, limit: 6 });
    if ($('artist-q').value.trim() !== q) return;
    artistResults = (res.data || []).filter((a) => !state.artists.some((x) => x.id === a.id));
    artistIdx = -1;
    const ul = $('artist-sugg');
    ul.innerHTML = artistResults.length
      ? artistResults.map((a, i) => `<li data-i="${i}">
          <img class="cover round" src="${esc(a.picture_small)}" alt="">
          <div class="meta"><div class="t">${esc(a.name)}</div><div class="a">${(a.nb_fan || 0).toLocaleString('it-IT')} fan</div></div></li>`).join('')
      : '<li class="muted">Nessun artista trovato</li>';
    ul.hidden = false;
    ul.querySelectorAll('li[data-i]').forEach((li) => li.addEventListener('click', () => addArtist(artistResults[+li.dataset.i])));
  } catch (e) {
    console.error(e);
  }
}

function addArtist(a) {
  if (!a || state.artists.some((x) => x.id === a.id)) return;
  state.artists.push({ id: a.id, name: a.name, picture_small: a.picture_small });
  $('artist-q').value = '';
  $('artist-sugg').hidden = true;
  renderChips();
  $('artist-q').focus();
}
function removeArtist(id) {
  state.artists = state.artists.filter((a) => a.id !== id);
  renderChips();
}
function renderChips() {
  $('chips').innerHTML = state.artists.map((a) => `<span class="chip">
    <img src="${esc(a.picture_small)}" alt="">${esc(a.name)}
    <button type="button" data-id="${a.id}" aria-label="Rimuovi ${esc(a.name)}">×</button></span>`).join('');
  $('chips').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => removeArtist(+b.dataset.id)));
  $('also-related-row').hidden = !state.artists.length;
}

/* ---------- raccolta candidati ---------- */
$('go').addEventListener('click', () => findMatches());

// Ogni ricerca ha un id: se ne parte una nuova (es. cambia brano su Spotify) la precedente si ferma.
state.runId = 0;
async function findMatches() {
  const target = +$('bpm').value;
  if (!state.seed || !(target >= 40 && target <= 220)) { $('bpm').focus(); return false; }
  const run = ++state.runId;
  const stale = () => run !== state.runId;
  state.running = true;
  state.matches = [];
  state.spotifyUris.clear();
  $('go').disabled = true;
  $('results-card').hidden = false;
  $('results').innerHTML = '';
  $('progress').hidden = false;
  setProgress(0);
  renderSpotifyBox();

  try {
    const seed = state.seed;
    const chosen = state.artists;
    const useRelated = !chosen.length || $('also-related').checked;
    let related = [];
    if (useRelated) {
      setStatus('Cerco artisti simili…');
      const r = await dz(`/artist/${seed.artist.id}/related`, { limit: 15 }).catch(() => ({ data: [] }));
      related = [seed.artist, ...(r.data || []).slice(0, 14)].filter((a) => !chosen.some((c) => c.id === a.id));
    }
    if (stale()) return false;

    const seen = new Set([songKey(seed)]);
    const candidates = new Map();
    const add = (t) => {
      if (!t || t.readable === false) return;
      const k = songKey(t);
      if (seen.has(k)) return;
      seen.add(k);
      candidates.set(t.id, t);
    };
    setStatus(chosen.length ? 'Raccolgo i brani degli artisti scelti…' : 'Raccolgo i brani degli artisti simili…');
    // Artisti scelti: più brani a testa e solo quelli in cui sono l'artista principale.
    const perChosen = Math.max(12, Math.floor(100 / Math.max(1, chosen.length)));
    const chosenLists = await Promise.all(chosen.map((a) =>
      dz(`/artist/${a.id}/top`, { limit: Math.min(50, perChosen) })
        .then((l) => (l.data || []).filter((t) => t.artist.id === a.id))
        .catch(() => [])));
    chosenLists.forEach((l) => l.forEach(add));

    if (useRelated) {
      const lists = await Promise.all([
        dz(`/artist/${seed.artist.id}/radio`, { limit: 30 }).catch(() => ({ data: [] })),
        ...related.map((a) => dz(`/artist/${a.id}/top`, { limit: 6 }).catch(() => ({ data: [] }))),
      ]);
      lists.forEach((l) => (l.data || []).forEach(add));
    }
    if (stale()) return false;

    const ids = [...candidates.keys()].slice(0, 140);
    let done = 0;
    setStatus(`Leggo il BPM di ${ids.length} brani…`);
    await Promise.all(ids.map(async (id) => {
      if (stale()) return;
      try {
        const t = await dz(`/track/${id}`);
        if (!stale() && t.bpm > 0) { state.matches.push(t); refilter(); }
      } catch (e) { /* brano non disponibile: lo saltiamo */ }
      if (!stale()) setProgress(++done / ids.length);
    }));
    if (stale()) return false;
    refilter();
    setStatus(state.matches.length ? '' : 'Deezer non ha il BPM per questi brani. Prova un altro brano di partenza.');
    return true;
  } catch (e) {
    console.error(e);
    if (!stale()) setStatus('Errore: ' + e.message);
    return false;
  } finally {
    if (!stale()) {
      state.running = false;
      $('go').disabled = false;
      $('progress').hidden = true;
      saveSession();
    }
  }
}

function setProgress(p) { $('bar').style.width = Math.round(p * 100) + '%'; }
function setStatus(s) { $('status').textContent = s; $('status').hidden = !s; }

/* ---------- risultati ---------- */
function currentList() {
  const target = +$('bpm').value;
  const tol = +$('tol').value;
  const half = $('half').checked;
  return state.matches
    .map((t) => ({ t, ...tempoDistance(t.bpm, target, half) }))
    .filter((m) => m.d <= tol)
    .sort((a, b) => a.d - b.d || b.t.rank - a.t.rank);
}

let renderQueued = false;
function refilter() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; renderResults(); }, 60);
}

function renderResults() {
  if ($('results-card').hidden) return;
  const list = currentList();
  $('count').textContent = state.matches.length ? `· ${list.length} su ${state.matches.length} analizzati` : '';
  const canQueue = isLoggedIn();
  $('results').innerHTML = list.map(({ t, d, tag }) => {
    const sp = state.spotifyUris.get(t.id);
    const queued = live.queued.has(songKey(t));
    return `<li>
      <button class="play" data-id="${t.id}" ${t.preview ? '' : 'disabled'} aria-label="Ascolta anteprima">▶</button>
      ${canQueue ? `<button class="play qadd${queued ? ' done' : ''}" data-q="${t.id}" title="Metti in coda su Spotify" aria-label="Metti in coda su Spotify">${queued ? '✓' : '+'}</button>` : ''}
      <img class="cover" src="${esc(t.album.cover_small)}" alt="">
      <div class="meta"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist.name)}</div></div>
      <div class="tempo"><b>${Math.round(t.bpm)}</b>${tag ? `<span class="tag">${tag}</span>` : ''}<span class="d">${d < 0.5 ? 'stesso tempo' : '±' + d.toFixed(1)}</span></div>
      <div class="links"><a class="sp" href="${esc(sp ? sp.url : spotifySearchUrl(t))}" target="_blank" rel="noopener" title="${sp ? 'Apri il brano su Spotify' : 'Cerca il brano su Spotify'}">Spotify</a><a class="dz" href="${esc(t.link)}" target="_blank" rel="noopener">Deezer</a></div>
    </li>`;
  }).join('');
  $('results').querySelectorAll('.play[data-id]').forEach((b) => b.addEventListener('click', () => togglePreview(b)));
  $('results').querySelectorAll('.qadd').forEach((b) => b.addEventListener('click', () => {
    const t = state.matches.find((m) => m.id === +b.dataset.q);
    if (t && !b.classList.contains('done')) queueTrack(t, b);
  }));
  renderSpotifyBox();
}

const player = $('player');
let playingId = null;
function togglePreview(btn) {
  const id = +btn.dataset.id;
  const t = state.matches.find((m) => m.id === id);
  document.querySelectorAll('.play.on').forEach((b) => { b.classList.remove('on'); b.textContent = '▶'; });
  if (playingId === id && !player.paused) { player.pause(); playingId = null; return; }
  player.src = t.preview;
  player.play();
  playingId = id;
  btn.classList.add('on');
  btn.textContent = '❚❚';
}
player.addEventListener('ended', () => {
  playingId = null;
  document.querySelectorAll('.play.on').forEach((b) => { b.classList.remove('on'); b.textContent = '▶'; });
});

/* ---------- Spotify (Authorization Code + PKCE, senza backend) ---------- */
const SCOPES = [
  'playlist-modify-private', 'playlist-modify-public',
  'user-read-currently-playing', 'user-modify-playback-state',
];

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function spotifyLogin() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const st = b64url(crypto.getRandomValues(new Uint8Array(12)));
  sessionStorage.setItem('sp_verifier', verifier);
  sessionStorage.setItem('sp_state', st);
  saveSession();
  const qs = new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES.join(' '), state: st,
  });
  location.href = 'https://accounts.spotify.com/authorize?' + qs;
}

async function handleSpotifyCallback() {
  const p = new URLSearchParams(location.search);
  if (!p.has('code') && !p.has('error')) return;
  history.replaceState(null, '', REDIRECT_URI);
  if (p.get('error') || p.get('state') !== sessionStorage.getItem('sp_state')) return;
  const body = new URLSearchParams({
    client_id: CLIENT_ID, grant_type: 'authorization_code', code: p.get('code'),
    redirect_uri: REDIRECT_URI, code_verifier: sessionStorage.getItem('sp_verifier') || '',
  });
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
  });
  if (!r.ok) { console.error('token', await r.text()); return; }
  storeToken(await r.json());
  sessionStorage.removeItem('sp_denied'); // magari nel frattempo è stato abilitato: riproviamo
}

function storeToken(tok, prevRefresh) {
  sessionStorage.setItem('sp_token', JSON.stringify({
    access: tok.access_token,
    refresh: tok.refresh_token || prevRefresh || null,
    scope: tok.scope || '',
    exp: Date.now() + tok.expires_in * 1000 - 60000,
  }));
}
function readToken() {
  try {
    const t = JSON.parse(sessionStorage.getItem('sp_token'));
    // Un token di una versione precedente, senza i permessi nuovi, va rifatto.
    if (!t || SCOPES.some((s) => !(t.scope || '').split(' ').includes(s))) return null;
    return t;
  } catch { return null; }
}
const isLoggedIn = () => { const t = readToken(); return !!t && (t.exp > Date.now() || !!t.refresh); };

async function accessToken() {
  const t = readToken();
  if (!t) return null;
  if (t.exp > Date.now()) return t.access;
  if (!t.refresh) return null;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: CLIENT_ID }),
  });
  if (!r.ok) { sessionStorage.removeItem('sp_token'); return null; }
  storeToken(await r.json(), t.refresh);
  return readToken().access;
}

async function sp(path, opts = {}) {
  const token = await accessToken();
  if (!token) { const e = new Error('Spotify: login scaduto'); e.status = 401; throw e; }
  const r = await fetch('https://api.spotify.com/v1' + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (r.status === 429) { await sleep((+r.headers.get('Retry-After') || 2) * 1000); return sp(path, opts); }
  if (!r.ok) {
    const e = new Error(`Spotify ${r.status}`); e.status = r.status; e.body = await r.text();
    if (r.status === 401) sessionStorage.removeItem('sp_token');
    throw e;
  }
  const text = await r.text(); // alcuni endpoint (es. coda) rispondono 200 senza JSON
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

async function spotifyUriFor(t) {
  let hit = state.spotifyUris.get(t.id);
  if (hit === undefined) { hit = await findOnSpotify(t).catch(() => null); state.spotifyUris.set(t.id, hit); }
  return hit;
}

async function findOnSpotify(t) {
  const queries = [];
  if (t.isrc) queries.push(`isrc:${t.isrc}`);
  queries.push(`track:${t.title_short || t.title} artist:${t.artist.name}`);
  for (const q of queries) {
    const res = await sp('/search?' + new URLSearchParams({ q, type: 'track', limit: 1 }));
    const hit = res.tracks && res.tracks.items[0];
    if (hit) return { uri: hit.uri, url: hit.external_urls.spotify };
  }
  return null;
}

async function createPlaylist(name, description) {
  const body = JSON.stringify({ name, description, public: false });
  try {
    return await sp('/me/playlists', { method: 'POST', body });
  } catch (e) {
    if (e.status !== 404 && e.status !== 405) throw e;
    const me = await sp('/me');
    return sp(`/users/${encodeURIComponent(me.id)}/playlists`, { method: 'POST', body });
  }
}

async function addToPlaylist(id, uris) {
  for (let i = 0; i < uris.length; i += 100) {
    const body = JSON.stringify({ uris: uris.slice(i, i + 100) });
    try {
      await sp(`/playlists/${id}/items`, { method: 'POST', body });
    } catch (e) {
      if (e.status !== 404 && e.status !== 405) throw e;
      await sp(`/playlists/${id}/tracks`, { method: 'POST', body });
    }
  }
}

async function saveToSpotify(btn) {
  const list = currentList().slice(0, 50);
  if (!list.length) return;
  btn.disabled = true;
  try {
    const uris = [];
    for (let i = 0; i < list.length; i++) {
      btn.textContent = `Cerco su Spotify ${i + 1}/${list.length}…`;
      const hit = await spotifyUriFor(list[i].t);
      if (hit) uris.push(hit.uri);
    }
    btn.textContent = 'Creo la playlist…';
    const seed = state.seed;
    const pl = await createPlaylist(
      `${$('bpm').value} BPM · ${seed.title}`,
      `Brani a ~${$('bpm').value} BPM simili a ${seed.artist.name} – ${seed.title}. Creata con Tempo Match.`,
    );
    await addToPlaylist(pl.id, uris);
    renderResults();
    $('spotify-box').innerHTML = `<span>✓ ${uris.length} brani salvati</span>
      <a class="btn green small" href="${esc(pl.external_urls.spotify)}" target="_blank" rel="noopener">Apri playlist</a>`;
  } catch (e) {
    console.error(e, e.body);
    if (isNotInvited(e)) { handleNotInvited(); return; }
    btn.disabled = false;
    btn.textContent = 'Errore, riprova';
  }
}

function renderSpotifyBox() {
  const box = $('spotify-box');
  if (!CLIENT_ID || state.running || !state.matches.length) { box.innerHTML = ''; return; }
  if (box.querySelector('a.btn')) return; // playlist già creata
  if (!isLoggedIn()) {
    box.innerHTML = '<button class="btn green small" id="sp-login">Collega Spotify</button>';
    $('sp-login').onclick = spotifyLogin;
  } else if (!box.querySelector('#sp-save')) {
    box.innerHTML = '<button class="btn green small" id="sp-save">Salva come playlist</button>';
    $('sp-save').onclick = (e) => saveToSpotify(e.currentTarget);
  }
}

/* ---------- Segui Spotify: brano in ascolto, coda, Auto-DJ ---------- */
const POLL_MS = 6000;
const live = { on: false, timer: null, lastId: null, played: new Set(), queued: new Set(), now: '', note: '' };

// Riga 1: cosa suona su Spotify. Riga 2: ultima azione (coda, errori).
function setLive(text, on = live.on) {
  $('live-status').textContent = text;
  $('live-status').classList.toggle('on', on);
}
function setNow(text) { live.now = text; setLive(live.note ? `${text}\n${live.note}` : text); }
function setNote(text) { live.note = text; setNow(live.now); }

function renderLive() {
  $('live').hidden = !CLIENT_ID;
  $('follow').textContent = live.on ? 'Smetti di seguire' : (isLoggedIn() ? 'Segui Spotify' : 'Collega e segui Spotify');
  $('follow').classList.toggle('on', live.on);
  $('autoq-row').hidden = !live.on;
  renderInvite();
}

function renderInvite() {
  const el = $('invite');
  const denied = !!sessionStorage.getItem('sp_denied');
  const link = INVITE ? ` <a href="${esc(INVITE)}" target="_blank" rel="noopener">Chiedi l’accesso</a>` : '';
  if (denied) {
    el.innerHTML = `Il tuo account Spotify non è ancora abilitato: la parte Spotify è su invito.${link}
      Puoi comunque cercare, ascoltare le anteprime e aprire i brani su Spotify.`;
  } else {
    el.innerHTML = `Login Spotify in beta su invito.${link}`;
  }
  el.hidden = !CLIENT_ID || (!denied && isLoggedIn());
}

// Login riuscito ma utente non in "User Management": usciamo con un messaggio chiaro.
function handleNotInvited() {
  sessionStorage.setItem('sp_denied', '1');
  sessionStorage.removeItem('sp_token');
  if (live.on) stopFollow('');
  $('live-status').textContent = '';
  renderLive();
  refilter();
  renderSpotifyBox();
}

$('follow').addEventListener('click', () => {
  if (live.on) { stopFollow(); return; }
  if (!isLoggedIn()) { sessionStorage.setItem('tm_follow', '1'); spotifyLogin(); return; }
  startFollow();
});
$('autoq').addEventListener('change', () => {
  try { localStorage.setItem('tm_autoq', $('autoq').checked ? '1' : ''); } catch { /* non importa */ }
  if ($('autoq').checked && live.on && !state.running) autoQueue();
});

function startFollow() {
  live.on = true;
  live.lastId = null;
  renderLive();
  setLive('Collegamento a Spotify…');
  poll();
  live.timer = setInterval(poll, POLL_MS);
}
function stopFollow(message = 'Non sto più seguendo Spotify.') {
  live.on = false;
  clearInterval(live.timer);
  renderLive();
  setLive(message, false);
}

let polling = false;
async function poll() {
  if (polling || !live.on) return;
  polling = true;
  try {
    const np = await sp('/me/player/currently-playing');
    const it = np && np.item;
    if (!it || np.currently_playing_type !== 'track') {
      setNow('Niente in riproduzione su Spotify: fai partire un brano.');
      return;
    }
    const who = it.artists.map((a) => a.name).join(', ');
    if (it.id !== live.lastId) live.note = '';
    setNow(`${np.is_playing ? 'In ascolto' : 'In pausa'} su Spotify: ${who} – ${it.name}`);
    if (it.id === live.lastId) return;
    live.lastId = it.id;
    followTrack(it); // non aspettiamo: la ricerca dura qualche secondo e il polling deve continuare
  } catch (e) {
    console.error(e, e.body);
    if (isNotInvited(e)) handleNotInvited();
    else if (e.status === 401) stopFollow('Login Spotify scaduto: ricollegati.');
    else if (e.status === 403) stopFollow('Spotify ha negato l’accesso.');
    else setNote('Spotify non risponde, riprovo…');
  } finally {
    polling = false;
  }
}

async function deezerFromSpotify(it) {
  const isrc = it.external_ids && it.external_ids.isrc;
  if (isrc) {
    try {
      const t = await dz(`/track/isrc:${encodeURIComponent(isrc)}`);
      if (t && t.id) return t;
    } catch { /* non trovato per ISRC: provo per titolo */ }
  }
  // La ricerca avanzata di Deezer (artist:"…" track:"…") fallisce con la punteggiatura: uso quella libera
  // e tengo solo i risultati dello stesso artista, preferendo il titolo identico.
  const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const artist = it.artists[0].name;
  const base = it.name.replace(/\s+-\s+.*$/, ''); // "Titolo - Remastered 2011" → "Titolo"
  for (const title of [base, base.replace(/\s*[([].*?[)\]]/g, '')]) {
    const res = await dz('/search', { q: `${artist} ${title}`, limit: 8 });
    const same = (res.data || []).filter((t) => norm(t.artist.name) === norm(artist));
    const hit = same.find((t) => norm(t.title) === norm(it.name)) || same[0];
    if (hit) return dz(`/track/${hit.id}`);
  }
  return null;
}

async function followTrack(it) {
  const myId = it.id;
  let t = null;
  try { t = await deezerFromSpotify(it); } catch (e) { console.error(e); }
  if (live.lastId !== myId) return; // nel frattempo è cambiato brano
  if (!t) { setNote(`Non trovo “${it.name}” su Deezer: non posso leggerne il BPM.`); return; }
  live.played.add(songKey(t));
  setSeed(t, { keepBpm: true });
  if (!(+$('bpm').value >= 40)) {
    setStatus('Deezer non ha il BPM di questo brano: usa Tap per impostarlo.');
    return;
  }
  const ok = await findMatches();
  if (ok && live.on && live.lastId === myId && $('autoq').checked) autoQueue();
}

async function queueTrack(t, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const hit = await spotifyUriFor(t);
    if (!hit) throw Object.assign(new Error('non trovato'), { notFound: true });
    await sp('/me/player/queue?' + new URLSearchParams({ uri: hit.uri }), { method: 'POST' });
    live.queued.add(songKey(t));
    setNote(`➜ In coda: ${t.artist.name} – ${t.title} (${Math.round(t.bpm)} BPM)`);
    refilter();
    return true;
  } catch (e) {
    console.error(e, e.body);
    if (isNotInvited(e)) { handleNotInvited(); return false; }
    const msg = e.notFound ? `“${t.title}” non è su Spotify.`
      : e.status === 403 ? 'Per mettere in coda serve Spotify Premium.'
      : e.status === 404 ? 'Nessun dispositivo Spotify attivo: fai partire la musica e riprova.'
      : 'Non riesco a mettere in coda, riprova.';
    setNote(msg);
    if (btn) { btn.disabled = false; btn.textContent = '+'; }
    return false;
  }
}

// Auto-DJ: il brano più vicino al tempo che non hai ancora ascoltato né messo in coda in questa sessione.
async function autoQueue() {
  for (const { t } of currentList()) {
    const k = songKey(t);
    if (live.played.has(k) || live.queued.has(k)) continue;
    if (await queueTrack(t)) return;
    if (!state.spotifyUris.get(t.id)) continue; // non è su Spotify: prova il prossimo
    return; // errore di Spotify (Premium, dispositivo): inutile insistere
  }
}

/* ---------- sessione: sopravvive al redirect di login ---------- */
function saveSession() {
  try {
    sessionStorage.setItem('tm_session', JSON.stringify({
      seed: state.seed, matches: state.matches,
      bpm: $('bpm').value, tol: $('tol').value, half: $('half').checked,
      artists: state.artists, alsoRelated: $('also-related').checked,
    }));
  } catch { /* storage pieno o bloccato: pazienza */ }
}
function restoreSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem('tm_session'));
    if (!s || !s.seed) return;
    state.seed = s.seed;
    state.matches = s.matches || [];
    $('q').value = `${s.seed.artist.name} – ${s.seed.title}`;
    renderSeed();
    $('controls').hidden = false;
    $('bpm').value = s.bpm; $('tol').value = s.tol; $('half').checked = s.half;
    $('tolv').textContent = '±' + s.tol;
    state.artists = s.artists || [];
    $('also-related').checked = !!s.alsoRelated;
    renderChips();
    setPulse(+s.bpm);
    if (state.matches.length) { $('results-card').hidden = false; setStatus(''); renderResults(); }
  } catch { /* niente da ripristinare */ }
}

(async () => {
  await handleSpotifyCallback().catch(console.error);
  restoreSession();
  try { $('autoq').checked = localStorage.getItem('tm_autoq') === '1'; } catch { /* non importa */ }
  renderLive();
  if (sessionStorage.getItem('tm_follow')) {
    sessionStorage.removeItem('tm_follow');
    if (isLoggedIn()) startFollow();
  }
})();

/* ---------- footer: anno corrente ---------- */
function updateYear() {
  const el = document.getElementById('year');
  if (el) el.textContent = new Date().getFullYear();
}
updateYear();
