(() => {
'use strict';
const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const KEY = 'october-matchbox';
const COLD_DAYS = 21;          // a match nobody has touched in this long starts going cold
const FLURRY_GAP = 10 * 60e3;  // sparks caught within this window of each other count as one flurry
const DAY = 864e5;

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
const btn = (text, onclick, cls = 'btn') => el('button', { type: 'button', textContent: text, onclick, className: cls });

/* ---------- Days (a day turns over at 4am, because the good hours run past midnight) ---------- */
const dayKey = (t = Date.now()) => {
  const d = new Date(t - 4 * 36e5);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const daysSince = t => Math.round((new Date(dayKey() + 'T12:00').getTime() - new Date(dayKey(t) + 'T12:00').getTime()) / DAY);
const ago = t => { const d = daysSince(t); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };
const plural = (n, word, many) => n + ' ' + (n === 1 ? word : many || word + 's');

/* ---------- Storage: words in localStorage (written at once, never lost), photos in IndexedDB ---------- */
const fresh = () => ({
  v: 1, matches: [], candles: [], lines: [], spurts: [],
  drawers: ['Writing', 'Drawing', 'The shop', 'Thryft', 'Home', 'Odd finds'],
  shop: { cap: 90, day: dayKey(), used: 0, borrowed: 0, running: null },
  drawersMod: 0, shopMod: 0, dead: {}, backedUp: null,
});
let state = fresh();
try { const raw = localStorage.getItem(KEY); if (raw) state = Object.assign(fresh(), JSON.parse(raw)); } catch { /* start fresh */ }

// Every record carries "mod", the moment it last changed, so two devices can tell whose copy is newer.
// Rather than remembering to set it everywhere, save() compares each record with how it looked last time.
const KINDS = ['matches', 'candles', 'lines', 'spurts'];
const records = () => KINDS.flatMap(k => state[k]);
const strip = r => { const { mod, ...rest } = r; return JSON.stringify(rest); };
let snap = new Map(), snapDrawers = '', snapShop = '';
function resnap() {
  snap = new Map();
  for (const r of records()) { if (!r.mod) r.mod = r.touched || r.lit || r.at || r.started || Date.now(); snap.set(r.id, strip(r)); }
  snapDrawers = JSON.stringify(state.drawers); snapShop = JSON.stringify(state.shop);
}
function stamp() {
  const now = Date.now(), seen = new Set();
  for (const r of records()) {
    seen.add(r.id);
    const j = strip(r);
    if (snap.get(r.id) !== j) { r.mod = now; snap.set(r.id, j); }
  }
  for (const id of [...snap.keys()]) if (!seen.has(id)) { state.dead[id] = now; snap.delete(id); }
  if (JSON.stringify(state.drawers) !== snapDrawers) { state.drawersMod = now; snapDrawers = JSON.stringify(state.drawers); }
  if (JSON.stringify(state.shop) !== snapShop) { state.shopMod = now; snapShop = JSON.stringify(state.shop); }
}
const write = () => {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch { notice('This device is out of room. Save a copy from Keeping.'); }
};
function save() { stamp(); write(); syncSoon(); }
resnap();

let db;
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open(KEY, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('photos');
  r.onsuccess = () => { db = r.result; db.onclose = () => { db = null; }; ok(db); };
  r.onerror = () => no(r.error);
});
async function photos(mode, work) {
  const run = async () => {
    if (!db) await openDb();
    return new Promise((ok, no) => {
      const t = db.transaction('photos', mode);
      const req = work(t.objectStore('photos'));
      t.oncomplete = () => ok(req && req.result);
      t.onerror = t.onabort = () => no(t.error);
    });
  };
  try { return await run(); } catch { db = null; return run(); }
}
const photoCache = new Map();
async function getPhoto(id, localOnly) {
  if (!photoCache.get(id)) {
    let data = await photos('readonly', s => s.get(id)).catch(() => null);
    if (!data && !localOnly && cfg.token) { data = await fetchPhoto(id).catch(() => null); if (data) await photos('readwrite', s => s.put(data, id)).catch(() => {}); }
    photoCache.set(id, data || null);
  }
  return photoCache.get(id);
}
const putPhoto = (id, data) => { photoCache.set(id, data); return photos('readwrite', s => s.put(data, id)); };
const dropPhoto = id => { photoCache.delete(id); return photos('readwrite', s => s.delete(id)).catch(() => {}); };

function shrink(file) {
  return new Promise((ok, no) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1400 / Math.max(img.width, img.height));
      const c = el('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      ok(c.toDataURL('image/jpeg', .82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('photo')); };
    img.src = url;
  });
}

/* ---------- Sync: one private GitHub repo holds matchbox.json and a photos folder ---------- */
const SYNC_KEY = KEY + '-sync', FILE = 'matchbox.json';
let cfg = { token: '', repo: 'theoctobercreative/matchbox-data', last: 0 };
try { Object.assign(cfg, JSON.parse(localStorage.getItem(SYNC_KEY) || '{}')); } catch { /* not set up */ }
const saveCfg = () => localStorage.setItem(SYNC_KEY, JSON.stringify(cfg));
const sync = { busy: false, again: false, error: '', timer: 0, stale: false };

const b64 = text => { const b = new TextEncoder().encode(text); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = data => new TextDecoder().decode(Uint8Array.from(atob(data.replace(/\s/g, '')), c => c.charCodeAt(0)));
function api(path, opts = {}) {
  return fetch('https://api.github.com/repos/' + cfg.repo + path, { ...opts, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
}
class SyncError extends Error {}
const check = r => {
  if (r.status === 401) throw new SyncError('The access key stopped working. Make a new one on GitHub and paste it in.');
  if (r.status === 403 || r.status === 404) throw new SyncError('The access key cannot reach ' + cfg.repo + '. Check that it has Contents set to Read and write for that repository.');
  if (!r.ok) throw new Error('GitHub answered ' + r.status);
  return r;
};
async function readFile(path) {
  const r = await api('/contents/' + path);
  if (r.status === 404 && (await r.clone().json().catch(() => ({}))).message !== 'Bad credentials') {
    // A missing file is fine, a missing repository is not.
    if (path === FILE) check(await api(''));
    return null;
  }
  const j = await check(r).json();
  // Files over 1 MB come back empty and have to be fetched as a blob.
  const data = j.content ? j.content : (await check(await api('/git/blobs/' + j.sha)).json()).content;
  return { sha: j.sha, data };
}
const writeFile = (path, data, sha, message) => api('/contents/' + path, { method: 'PUT', body: JSON.stringify({ message, content: data, ...(sha ? { sha } : {}) }) });

const shared = () => ({ v: 1, matches: state.matches, candles: state.candles, lines: state.lines, spurts: state.spurts, drawers: state.drawers, drawersMod: state.drawersMod, shop: state.shop, shopMod: state.shopMod, dead: state.dead });
// Folds another device's copy into this one. The newer version of each record wins. Returns true if anything here changed.
function merge(theirs) {
  let changed = false;
  for (const [id, t] of Object.entries(theirs.dead || {})) if (!(state.dead[id] >= t)) { state.dead[id] = t; changed = true; }
  for (const id of Object.keys(state.dead)) if (state.dead[id] < Date.now() - 180 * DAY) delete state.dead[id];
  for (const kind of KINDS) {
    const mine = new Map(state[kind].map(r => [r.id, r]));
    for (const r of theirs[kind] || []) {
      const have = mine.get(r.id);
      if (have) { if ((r.mod || 0) > (have.mod || 0)) { for (const k of Object.keys(have)) delete have[k]; Object.assign(have, r); changed = true; } }
      else if (!(state.dead[r.id] >= (r.mod || 0))) { state[kind].push(r); changed = true; }
    }
    const before = state[kind].length;
    state[kind] = state[kind].filter(r => !(state.dead[r.id] >= (r.mod || 0)));
    if (state[kind].length !== before) changed = true;
  }
  state.matches.sort((a, b) => b.made - a.made || (a.id < b.id ? -1 : 1));
  state.candles.sort((a, b) => b.lit - a.lit || (a.id < b.id ? -1 : 1));
  state.lines.sort((a, b) => a.ord - b.ord || (a.id < b.id ? -1 : 1));
  state.spurts.sort((a, b) => a.started - b.started || (a.id < b.id ? -1 : 1));
  if ((theirs.drawersMod || 0) > (state.drawersMod || 0)) { state.drawers = theirs.drawers; state.drawersMod = theirs.drawersMod; changed = true; }
  if ((theirs.shopMod || 0) > (state.shopMod || 0)) { state.shop = theirs.shop; state.shopMod = theirs.shopMod; changed = true; }
  // Two devices may each have lit a candle while apart. The most recently lit one stays lit.
  const burning = state.candles.filter(c => c.status === 'lit');
  for (const c of burning.slice(1)) { c.status = 'mantel'; c.set = Date.now(); c.mod = Date.now(); changed = true; }
  resnap();
  return changed;
}

async function syncState() {
  for (let tries = 0; tries < 3; tries++) {
    const remote = await readFile(FILE);
    if (remote && merge(JSON.parse(unb64(remote.data)))) { write(); sync.stale = true; }
    const mine = JSON.stringify(shared());
    if (remote && JSON.stringify(JSON.parse(unb64(remote.data))) === mine) return;
    const r = await writeFile(FILE, b64(mine), remote && remote.sha, 'Spark sync');
    if (r.status === 409 || r.status === 422) continue;   // the other device wrote first, so read again
    check(r);
    return;
  }
}
async function syncPhotos() {
  const want = [...state.matches, ...state.lines].filter(m => m.photo).map(m => m.photo);
  if (!want.length) return;
  const r = await api('/contents/photos');
  const there = new Set(r.status === 404 ? [] : (await check(r).json()).map(f => f.name));
  for (const id of want) {
    if (there.has(id + '.jpg')) continue;
    const data = await getPhoto(id, true);
    if (!data) continue;
    const put = await writeFile('photos/' + id + '.jpg', data.split(',')[1], null, 'Spark photo');
    if (put.status !== 422) check(put);   // 422 means it is already there
  }
}
async function fetchPhoto(id) {
  const f = await readFile('photos/' + id + '.jpg');
  return f && 'data:image/jpeg;base64,' + f.data.replace(/\s/g, '');
}
async function syncNow() {
  if (!cfg.token) return;
  if (sync.busy) { sync.again = true; return; }
  if (!navigator.onLine) { sync.error = 'offline'; return; }
  sync.busy = true; clearTimeout(sync.timer);
  try {
    await syncState(); await syncPhotos();
    cfg.last = Date.now(); saveCfg(); sync.error = '';
  } catch (e) {
    const first = !sync.error;
    sync.error = e instanceof SyncError ? e.message : 'offline';
    if (first && e instanceof SyncError) notice('Sync has stopped. Look in Keeping.');
  }
  sync.busy = false;
  if (sync.stale) refresh();
  if (sync.again) { sync.again = false; syncSoon(); }
}
function syncSoon() { if (!cfg.token) return; clearTimeout(sync.timer); sync.timer = setTimeout(syncNow, 3000); }
// Redraw after another device's changes arrive, but never out from under a field being typed in.
const typing = () => dialog.open || drag || /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && $('view').contains(document.activeElement);
function refresh() { if (typing()) return; sync.stale = false; render(); }
const syncLine = () => !cfg.token ? 'Off on this device.' : sync.error === 'offline' ? 'Waiting for a connection. Everything is safe here in the meantime.'
  : sync.error ? sync.error : cfg.last ? 'On. Last synced ' + (Date.now() - cfg.last < 90e3 ? 'just now' : daysSince(cfg.last) ? ago(cfg.last)
    : 'at ' + new Date(cfg.last).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })) + '.' : 'On. First sync is under way.';

/* ---------- Doodles ---------- */
const svg = (box, w, inner) => {
  const t = el('template', { innerHTML: `<svg class="doodle" viewBox="${box}" width="${w}" aria-hidden="true"><g filter="url(#wob)">${inner}</g></svg>` });
  return t.content.firstChild;
};
const HOLDER = '<path d="M45 68c8-2 24-1 31 0l1 60c-10 2-24 2-33 0z"/><path d="M53 69c0 9 4 11 3 18"/>'
  + '<path d="M29 130c16-4 47-4 63 0-2 12-18 16-32 16s-29-4-31-16z"/><path d="M92 132c12-4 14 10 0 8"/>';
const icon = inner => { const t = el('template', { innerHTML: `<svg class="icon" viewBox="0 0 32 32" aria-hidden="true"><g filter="url(#wob2)">${inner}</g></svg>` }); return t.content.firstChild; };
const ICON = {
  candle: '<path d="M16 4c-3 4-3 7 0 8 3-1 3-4 0-8z"/><path d="M16 12v2"/><path d="M12 14.5c3-.5 5-.5 8 0v11c-3 .5-5 .5-8 0z"/><path d="M7 27c6-1 12-1 18 0"/>',
  box: '<path d="M3 11c6-.5 12-.5 18 0v11c-6 .5-12 .5-18 0z"/><path d="M21 13h8v7h-8"/><path d="M24 13v7M27 13v7"/><ellipse cx="12" cy="16.5" rx="5" ry="2.6"/>',
  mantel: '<path d="M3 19c9-.6 17-.6 26 0"/><path d="M6 19v9M26 19v9"/><path d="M10 19v-8M10 9c-1-2 1-3 0-5"/><path d="M17 19v-5M22 19v-10M22 7c-1-1.5 1-2.5 0-4"/>',
  shop: '<path d="M16 4l-9 8M16 4l9 8"/><path d="M4 12c8-.5 16-.5 24 0v12c-8 .6-16 .6-24 0z"/><path d="M10 18h12"/>',
  catch: '<path d="M16 3c1 7 3 10 10 13-7 2-9 5-10 13-1-8-3-11-10-13 7-3 9-6 10-13z"/>',
  earlier: '<path d="M5 8c7-.5 15-.5 22 0M5 16c7-.5 15-.5 22 0M5 24c5-.4 9-.4 14 0"/>',
  keeping: '<circle cx="9" cy="16" r="5"/><path d="M14 16h15M24 16v5M28 16v4"/>',
};
const DOODLE = {
  lit: () => svg('0 0 120 150', 136, '<g class="flame"><path d="M60 20c-10 16-13 29 0 36 13-7 10-21 0-36z"/><path d="M60 40c-3 5-3 9 0 11"/></g>'
    + '<path d="M60 57v10"/><path d="M38 30l-7-6M82 30l7-6M33 46h-9M87 46h9"/>' + HOLDER),
  out: () => svg('0 0 120 150', 120, '<path d="M60 58v9"/><path d="M60 52c-7-9 8-14 1-24-5-8 4-13 2-20"/>' + HOLDER),
  box: () => svg('0 0 170 110', 150, '<path d="M16 34c30-2 62-2 92 0l1 48c-30 2-62 2-93 0z"/><path d="M109 40c12-1 26-1 40 0l1 37c-14 1-28 1-41 0"/>'
    + '<path d="M120 40v37M131 40v37M142 40v37"/><circle class="fill" cx="120" cy="49" r="3.4"/><circle class="fill" cx="131" cy="52" r="3.4"/><circle class="fill" cx="142" cy="48" r="3.4"/>'
    + '<ellipse cx="62" cy="58" rx="30" ry="15"/><path d="M62 49l2.6 6 6.4.4-5 4 1.8 6.4-5.8-3.6-5.8 3.6 1.8-6.4-5-4 6.4-.4z"/>'),
  sign: word => svg('0 0 200 150', 190, '<circle cx="100" cy="12" r="4"/><path d="M100 16L44 58M100 16l56 42"/>'
    + '<path d="M24 58c50-3 102-3 152 0l1 62c-10 9-18-6-29 3-10 8-18-7-29 2-11 8-19-7-30 1-10 8-19-6-30 2-10 7-22-2-34-8z"/>'
    + `<text x="100" y="100">${word}</text>`),
};

/* ---------- Small helpers over the state ---------- */
const lit = () => state.candles.find(c => c.status === 'lit');
const inBox = () => state.matches.filter(m => m.status === 'box');
const isCold = m => !m.warm && daysSince(m.touched) >= COLD_DAYS;
const kindling = c => state.matches.filter(m => m.status === 'kindling' && m.candle === c.id);
const mineTag = x => x.mine === true ? el('span', { className: 'tag mine', textContent: 'Just for me' })
  : x.mine === false ? el('span', { className: 'tag', textContent: 'For sale' }) : null;

let noticeTimer;
function notice(text, undo) {
  const n = $('notice');
  n.replaceChildren(text); n.hidden = false;
  if (undo) {
    const b = btn('Undo', () => { n.hidden = true; undo(); }, 'undo');
    b.onpointerdown = b.onmousedown = e => e.preventDefault();
    n.append(b);
  }
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { n.hidden = true; }, undo ? 7000 : 3600);
}

/* ---------- Dialogs ---------- */
const dialog = $('dialog');
function show(...kids) {
  dialog.replaceChildren(...kids.flat().filter(Boolean));
  if (dialog.open) return;
  dialog.showModal();
  dialog.focus();   // otherwise the first field takes focus and the keyboard jumps up over the sheet
}
function hide() { if (dialog.open) dialog.close(); }
dialog.addEventListener('click', e => { if (e.target === dialog) hide(); });
dialog.addEventListener('close', () => { dialog.replaceChildren(); sync.stale = false; render(); focusLine(); });
function ask(title, body, yes, no = 'Not now') {
  return new Promise(ok => {
    let answered = false;
    const done = v => { answered = true; hide(); ok(v); };
    dialog.addEventListener('close', () => { if (!answered) ok(false); }, { once: true });
    show(el('h2', { textContent: title }), body && el('p', { className: 'muted', style: 'text-align:center', textContent: body }),
      el('div', { className: 'row' }, btn(no, () => done(false), 'btn quiet'), btn(yes, () => done(true))));
  });
}

/* ---------- Sparks ---------- */
let flurry = [];
function strike(text) {
  const now = Date.now();
  const m = { id: uid(), text, drawer: null, mine: null, photo: null, warm: false, status: 'box', candle: null, made: now, touched: now };
  state.matches.unshift(m);
  const last = flurry.length && state.matches.find(x => x.id === flurry[flurry.length - 1]);
  if (!last || now - last.made > FLURRY_GAP) flurry = [];
  flurry.push(m.id);
  save();
  const c = lit();
  notice(c ? 'In the box. The candle stays lit.' : 'In the box.');
  render();
}

async function light(m) {
  const cur = lit();
  if (cur && !await ask('One candle at a time', `"${cur.title}" is burning. Set it on the mantel and light this one instead?`, 'Light this one', 'Keep it burning')) return;
  if (cur) { cur.status = 'mantel'; cur.set = Date.now(); }
  const first = m.text.split('\n')[0];
  const c = { id: uid(), title: first.length > 70 ? first.slice(0, 67) + '...' : first, why: '', notes: m.text.length > first.length || first.length > 70 ? m.text : '',
    steps: [], status: 'lit', mine: m.mine, drawer: m.drawer, lit: Date.now(), set: null, sat: [], riffs: (m.riffs || []).slice() };
  state.candles.unshift(c);
  m.status = 'kindling'; m.candle = c.id; m.touched = Date.now();
  save(); hide(); tab = 'earlier'; sub = 'candle'; render();
  notice('Lit. Everything else can wait in the box.');
}
function relight(c) {
  const cur = lit();
  const go = () => { if (cur) { cur.status = 'mantel'; cur.set = Date.now(); } c.status = 'lit'; c.lit = Date.now(); save(); tab = 'earlier'; sub = 'candle'; render(); };
  if (!cur) return go();
  ask('One candle at a time', `"${cur.title}" is burning. Set it on the mantel and relight this one?`, 'Relight', 'Keep it burning').then(y => y && go());
}

/* ---------- Riffing: one odd question at a time, sometimes crossed with another spark from the box ---------- */
const PROMPTS = [
  'What is the smallest version of this you could make tonight?',
  'What if it were ten times bigger than you are picturing?',
  'Picture it sitting on a table in front of you. What do you see first?',
  'Which part of this are you actually excited about?',
  'Which part of it is only there out of obligation?',
  'What would make it stranger?',
  'What would make it funnier?',
  'What would make it prettier, and what would make it odder?',
  'What is the first sentence of the story it belongs to?',
  'Who lost it, and where was it found?',
  'Only three colors allowed. Which three?',
  'One hour and one pen. What happens?',
  'What would twelve-year-old you have wanted this to be?',
  'What if nobody ever saw it but you?',
  'Who is the one person who would gasp when they saw it?',
  'What is the version of this you would be a little embarrassed to make?',
  'What is the opposite of this idea, and is that one any good?',
  'If it had a smell, a sound, or a texture, what is it?',
  'What is it a detail of? Zoom all the way out.',
  'Zoom all the way in. What is the tiniest detail on it?',
  'What would it be as a {drawer} thing?',
  'If you had to give it away as a gift, who gets it and how is it wrapped?',
  'What old thing does it remind you of, and what would you steal from that?',
  'What is the rule this idea is quietly following? Break it.',
  'Where does it live? Name the room, the shelf, or the street.',
  'What is missing from it that would make you say "oh, there it is"?',
  'If it came in a set of three, what are the other two?',
  'What would you name it if the name did not have to sell anything?',
];
let deck = [], riffTurn = 0;
function nextPrompt(rec) {
  const mine = rec.title || rec.text;
  const others = state.matches.filter(m => m.id !== rec.id && m.status !== 'gone' && m.text !== mine);
  if (others.length && ++riffTurn % 3 === 0) {
    const o = others[Math.floor(Math.random() * others.length)].text.split('\n')[0];
    return `Cross it with another of your sparks: "${o.length > 90 ? o.slice(0, 87) + '...' : o}". What do the two make together?`;
  }
  if (!deck.length) deck = PROMPTS.map(q => [Math.random(), q]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  return deck.pop().replace('{drawer}', state.drawers[Math.floor(Math.random() * state.drawers.length)].toLowerCase());
}
function riff(rec, back) {
  if (!rec.riffs) rec.riffs = [];
  let q = nextPrompt(rec);
  const draw = () => {
    const answer = el('textarea', { className: 'field riff-answer', rows: 2, placeholder: 'Say anything. Half a thought counts.', ariaLabel: 'Your answer' });
    const keep = () => {
      const a = answer.value.trim();
      if (!a) return answer.focus();
      rec.riffs.push({ id: uid(), q, a }); if ('touched' in rec) rec.touched = Date.now();
      save(); q = nextPrompt(rec); draw();
    };
    answer.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); keep(); } };
    show(
      el('p', { className: 'caps', style: 'margin-top:0', textContent: 'Riffing on' }),
      el('p', { className: 'ital', style: 'text-align:center', textContent: rec.title || rec.text }),
      el('p', { className: 'prompt', textContent: q }),
      answer,
      el('div', { className: 'row' }, btn('Ask me another', () => { q = nextPrompt(rec); draw(); }, 'btn quiet'), btn('Keep that', keep)),
      rec.riffs.length ? el('p', { className: 'caps', textContent: 'Kept so far' }) : null,
      rec.riffs.length ? el('ul', { className: 'list riffs' }, rec.riffs.slice().reverse().map(r => el('li', null,
        el('span', { className: 'grow' }, el('span', { className: 'small muted', textContent: r.q }), el('br'), el('span', { textContent: r.a })),
        btn('Catch', () => { addLoose(r.a); notice('In the loose pile.'); }, 'link'),
        el('button', { type: 'button', className: 'x', textContent: '×', ariaLabel: 'Remove', onclick: () => { rec.riffs = rec.riffs.filter(x => x !== r); save(); draw(); } })))) : null,
      el('div', { className: 'row' }, btn('Take it to Claude', () => toClaude(rec), 'btn quiet'), btn('Done', back || hide)));
    answer.focus();
  };
  draw();
}
// Hands the idea and everything riffed so far to the Claude app for a real back-and-forth.
function toClaude(rec) {
  const kept = (rec.riffs || []).map(r => '- ' + r.q + '\n  ' + r.a).join('\n');
  let text = 'Riff on an idea with me. Be a playful, specific brainstorming partner. Ask me one question at a time, offer odd but concrete directions I would not think of, and build on what I say. '
    + 'Do not turn it into a plan, a strategy, or a to-do list.\n\nThe idea: ' + (rec.title || rec.text)
    + (rec.why ? '\nWhy it has me: ' + rec.why : '') + (rec.notes ? '\n\nMy notes so far:\n' + rec.notes : '') + (kept ? '\n\nWhat I have riffed so far:\n' + kept : '');
  if (text.length > 3000) text = text.slice(0, 3000) + '...';
  if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
  window.open('https://claude.ai/new?q=' + encodeURIComponent(text), '_blank');
  notice('Opening Claude. It is copied too, in case you need to paste it.');
}

function openMatch(m) {
  const text = el('textarea', { className: 'field', value: m.text, oninput: () => { m.text = text.value; m.touched = Date.now(); save(); } });
  const holder = el('div');
  const paint = async () => {
    holder.replaceChildren();
    if (m.photo) { const src = await getPhoto(m.photo); if (src) holder.append(el('img', { className: 'photo', src, alt: '' })); }
  };
  paint();
  const drawers = el('div', { className: 'chips' });
  const mines = el('div', { className: 'chips' });
  const chips = () => {
    drawers.replaceChildren(...state.drawers.map(d => el('button', { type: 'button', className: 'chip', textContent: d, ariaPressed: String(m.drawer === d),
      onclick: () => { m.drawer = m.drawer === d ? null : d; save(); chips(); } })));
    mines.replaceChildren(...[[true, 'Just for me'], [false, 'For sale']].map(([v, label]) => el('button', { type: 'button', className: 'chip', textContent: label,
      ariaPressed: String(m.mine === v), onclick: () => { m.mine = m.mine === v ? null : v; save(); chips(); } })));
  };
  chips();
  const c = lit();
  show(
    el('p', { className: 'caps', style: 'margin-top:0', textContent: 'Caught ' + ago(m.made) }),
    holder, text,
    el('p', { className: 'caps', textContent: 'Which drawer' }), drawers,
    el('p', { className: 'caps', textContent: 'Who is it for' }), mines,
    el('div', { className: 'row' },
      btn(m.riffs && m.riffs.length ? 'Riff some more' : 'Riff on it', () => riff(m, () => openMatch(m)), 'btn quiet'),
      btn(m.photo ? 'Change picture' : 'Add a picture', () => pickPhoto(m, paint), 'btn quiet'),
      btn(m.warm ? 'Not so warm' : 'This one is warm', () => { m.warm = !m.warm; m.touched = Date.now(); save(); hide(); }, 'btn quiet'),
      c && m.status === 'box' && btn('Feed the candle', () => { m.status = 'kindling'; m.candle = c.id; save(); hide(); notice('Added to "' + c.title + '".'); }, 'btn quiet')),
    el('div', { className: 'row' },
      btn('Let it go', () => { m.status = 'gone'; m.touched = Date.now(); save(); hide(); notice('Let go. No harm done.'); }, 'btn quiet'),
      m.status === 'box' && btn('Light it', () => light(m), 'btn red'),
      btn('Done', hide)));
}
function pickPhoto(m, then) {
  const input = $('photo');
  input.onchange = async () => {
    const f = input.files[0]; input.value = '';
    if (!f) return;
    try {
      const data = await shrink(f), id = uid();
      await putPhoto(id, data);
      if (m.photo) dropPhoto(m.photo);
      m.photo = id; m.touched = Date.now(); save(); then();
    } catch { notice('That picture would not open.'); }
  };
  input.click();
}

/* ---------- Catch: type first, sort later. A spurt is everything typed in one burst. ---------- */
const HERE_KEY = KEY + '-here', PREFS_KEY = KEY + '-prefs';
const prefs = { gap: 30, shop: false };   // gap: minutes away before the next line starts a new spurt
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')); } catch { /* defaults */ }
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
// Where the cursor is: which spurt, which line the next one goes under, and when this device was last used.
const here = { spurt: null, parent: null, active: 0, photo: null };
try { Object.assign(here, JSON.parse(localStorage.getItem(HERE_KEY) || '{}')); } catch { /* start clean */ }
const saveHere = () => localStorage.setItem(HERE_KEY, JSON.stringify(here));
const touchHere = () => { here.active = Date.now(); saveHere(); };
const lineBy = id => state.lines.find(l => l.id === id);
const linesOf = spurt => state.lines.filter(l => (l.spurt || null) === (spurt || null)).sort((a, b) => a.ord - b.ord);
const loose = () => linesOf(null);
let pileOpen = false;

// Coming back after a while starts a new spurt. The old one stays above, one tap from being continued.
function arrive() {
  if (here.spurt && !state.spurts.some(s => s.id === here.spurt)) { here.spurt = null; here.parent = null; }
  if (here.parent && !lineBy(here.parent)) here.parent = null;
  if (here.spurt && prefs.gap && Date.now() - here.active > prefs.gap * 60e3) { here.spurt = null; here.parent = null; }
  touchHere();
}
function addLine(text) {
  const now = Date.now();
  if (!here.spurt) { const s = { id: uid(), started: now, name: null }; state.spurts.push(s); here.spurt = s.id; here.parent = null; }
  if (here.parent && !lineBy(here.parent)) here.parent = null;
  state.lines.push({ id: uid(), spurt: here.spurt, parent: here.parent, text, at: now, ord: endOrd(here.spurt), photo: here.photo });
  here.photo = null; touchHere(); save();
}
function addLoose(text, from) {
  const now = Date.now();
  state.lines.push({ id: uid(), spurt: null, parent: null, text, at: now, ord: endOrd(null), photo: null, from: from || null });
  save();
}
const endOrd = spurt => { const all = linesOf(spurt); return Math.max(Date.now(), all.length ? all[all.length - 1].ord + 1 : 0); };
const newest = all => all.reduce((a, b) => (!a || b.at >= a.at ? b : a), null);
const lastAtLevel = () => linesOf(here.spurt).filter(l => (l.parent || null) === (here.parent || null)).pop();
function stepOut() {
  if (!here.parent) return false;
  const p = lineBy(here.parent);
  here.parent = p ? p.parent || null : null; saveHere(); drawComposer(); return true;
}
function tuck() {
  const box = $('line');
  if (box.value.trim() || here.photo) {
    // The line being typed goes under the line above it.
    const above = lastAtLevel();
    if (!above) return nudge('tuck');
    here.parent = above.id;
  } else {
    // Nothing typed yet, so the last line moves under the one before it.
    const last = newest(linesOf(here.spurt));
    if (!last || !moveIn(last)) return nudge('tuck');
    here.parent = last.parent; save();
  }
  saveHere(); render(); drawComposer();
}
function aside() {
  const box = $('line'), text = box.value.trim();
  if (text) { addLoose(text, here.spurt); box.value = ''; growLine(); }
  else {
    const last = here.spurt && newest(linesOf(here.spurt));
    if (!last) return nudge('aside');
    setAside(last);
  }
  render(); drawComposer();
  const pile = $('pile'); pile.classList.remove('bump'); void pile.offsetWidth; pile.classList.add('bump');
}
const nudge = id => { const b = $(id); b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); };
const growLine = () => { const box = $('line'); box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, innerHeight * .3) + 'px'; };
function drawComposer() {
  const p = here.parent && lineBy(here.parent);
  let depth = 0; for (let x = p; x; x = x.parent && lineBy(x.parent)) depth++;
  $('under').textContent = p ? 'Under: ' + (p.text || 'a picture') : '';
  $('composer').style.setProperty('--d', Math.min(depth, 6));
  const l = editing && lineBy(editing);
  $('composer').classList.toggle('editing', !!l);
  if (l) $('e-aside').textContent = l.spurt ? 'Aside' : 'Bring in';
  const n = loose().length;
  $('pile').textContent = n ? 'Loose pile · ' + n : 'Loose pile';
  $('pile').ariaExpanded = String(pileOpen);
  const pic = $('pic'); pic.hidden = !here.photo;
  if (here.photo) getPhoto(here.photo, true).then(src => { if (src) pic.src = src; });
}
function enterLine() {
  const box = $('line'), text = box.value.trim();
  if (!text && !here.photo) { stepOut(); return; }   // Enter on an empty line steps back out one level
  addLine(text); box.value = ''; growLine(); render(); drawComposer();
}
const focusLine = () => { if (tab === 'catch' && !dialog.open && !editing && !drag) $('line').focus({ preventScroll: true }); };
const when = t => {
  const time = new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), d = daysSince(t);
  return d <= 0 ? 'Today, ' + time : d === 1 ? 'Yesterday, ' + time : new Date(t).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
};
/* ---------- Rearranging: every move takes a line and everything under it ---------- */
// The lines of one spurt (or the loose pile) in reading order, each with its depth and real parent.
function tree(spurt) {
  const all = linesOf(spurt), ids = new Set(all.map(l => l.id)), out = [], seen = new Set();
  const visit = (l, depth, parent) => {
    if (seen.has(l.id)) return;
    seen.add(l.id); out.push({ l, depth, parent });
    for (const k of all) if (k.parent === l.id) visit(k, depth + 1, l.id);
  };
  for (const l of all) if (!ids.has(l.parent)) visit(l, 0, null);
  for (const l of all) visit(l, 0, null);   // two devices can tuck lines under each other; never let that hide them
  return out;
}
const branch = l => {
  const t = tree(l.spurt), i = t.findIndex(x => x.l === l);
  let j = i + 1; while (j < t.length && t[j].depth > t[i].depth) j++;
  return t.slice(i, j).map(x => x.l);
};
const spot = l => {
  const t = tree(l.spurt), me = t.find(x => x.l === l), sibs = t.filter(x => x.parent === me.parent).map(x => x.l);
  return { parent: me.parent, sibs, i: sibs.indexOf(l) };
};
// Puts a line under `parent`, right after the sibling `after` (null means first).
function place(l, spurt, parent, after) {
  const group = branch(l);
  spurt = spurt || null;
  if (parent && !lineBy(parent)) parent = null;
  const sibs = tree(spurt).filter(x => x.parent === (parent || null) && x.l !== l).map(x => x.l);
  const i = after ? sibs.findIndex(x => x.id === after) + 1 : 0;
  for (const x of group) x.spurt = spurt;
  l.parent = parent || null;
  const prev = sibs[i - 1], next = sibs[i];
  if (prev && next && next.ord - prev.ord < .01) {
    sibs.splice(i, 0, l);
    const base = sibs[0].ord; sibs.forEach((x, n) => { x.ord = base + n; });
  } else l.ord = prev && next ? (prev.ord + next.ord) / 2 : prev ? prev.ord + 1 : next ? next.ord - 1 : l.ord;
  if (here.parent && (lineBy(here.parent) || {}).spurt !== here.spurt) { here.parent = null; saveHere(); }
}
function moveIn(l) {
  const { sibs, i } = spot(l);
  if (!i) return false;
  const under = tree(l.spurt).filter(x => x.parent === sibs[i - 1].id).pop();
  place(l, l.spurt, sibs[i - 1].id, under && under.l.id); return true;
}
function moveOut(l, before) {
  const { parent } = spot(l);
  if (!parent) return false;
  const up = spot(lineBy(parent));
  place(l, l.spurt, up.parent, before ? (up.sibs[up.i - 1] || {}).id : parent); return true;
}
function moveUp(l) {
  const { sibs, i } = spot(l);
  if (!i) return moveOut(l, true);
  place(l, l.spurt, spot(l).parent, (sibs[i - 2] || {}).id); return true;
}
function moveDown(l) {
  const { parent, sibs, i } = spot(l);
  if (i === sibs.length - 1) return moveOut(l);
  place(l, l.spurt, parent, sibs[i + 1].id); return true;
}
// Remembers how some lines stood, and offers to put them back.
function undoable(lines, text, act) {
  const was = lines.map(l => ({ ...l }));
  act(); save();
  notice(text, () => {
    for (const w of was) {
      const l = lineBy(w.id);
      if (l) { for (const k of Object.keys(l)) delete l[k]; Object.assign(l, w); } else state.lines.push({ ...w });
    }
    editing = null; save(); render(); focusLine();
  });
}
function setAside(l) {
  undoable(branch(l), 'Set aside.', () => { l.from = l.spurt; const pile = tree(null).filter(x => !x.parent).pop(); place(l, null, null, pile && pile.l.id); });
}
function bringIn(l) {
  const to = here.spurt || (state.spurts.filter(s => linesOf(s.id).length).pop() || {}).id;
  if (!to) return false;
  const end = tree(to).filter(x => !x.parent).pop();
  undoable(branch(l), 'Back in the spurt.', () => place(l, to, null, end && end.l.id));
  return true;
}
// Deleting a line never takes the ones under it. They step up into its place.
function removeLine(l, words) {
  const kids = tree(l.spurt).filter(x => x.parent === l.id).map(x => x.l);
  if (words != null) l.text = words;   // what undo should bring back
  undoable([l, ...kids], 'Deleted.', () => {
    const { parent } = spot(l);
    let after = l.id;
    for (const k of kids) { place(k, l.spurt, parent, after); after = k.id; }
    if (here.parent === l.id) { here.parent = parent; saveHere(); }
    state.lines = state.lines.filter(x => x !== l);
  });
}

/* ---------- Editing: tap a line and type. Its tools replace the blank line until you are done. ---------- */
let editing = null, wording = '', redrawing = false;
function startEdit(id, caret) {
  if (editing === id) return;
  if (editing) endEdit(true);
  const l = lineBy(id);
  if (!l) return;
  editing = id; wording = l.text;
  render(); focusEdit(caret == null ? l.text.length : caret);
}
function focusEdit(caret) {
  const box = $('edit');
  if (!box) return;
  box.focus({ preventScroll: true }); box.setSelectionRange(caret, caret);
  box.closest('.ln').scrollIntoView({ block: 'nearest' });
}
function endEdit(quiet) {
  const l = editing && lineBy(editing);
  editing = null;
  if (l && !l.text.trim() && !l.photo) removeLine(l, wording);
  else if (l && l.text !== l.text.trim()) { l.text = l.text.trim(); save(); }
  if (!quiet) { render(); focusLine(); }
}
function editBox(l) {
  const box = el('textarea', { id: 'edit', rows: 1, value: l.text, ariaLabel: 'Edit this thought', autocapitalize: 'none', enterKeyHint: 'done' });
  const size = () => { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; };
  box.oninput = () => { const now = lineBy(l.id); if (now) { now.text = box.value.replace(/\n/g, ' '); touchHere(); save(); } size(); };
  box.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); endEdit(); }
    else if (e.key === 'Tab') { e.preventDefault(); editMove(e.shiftKey ? 'out' : 'in'); }
    else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); editMove(e.key === 'ArrowUp' ? 'up' : 'down'); }
    else if (e.key === 'Backspace' && !box.value) { e.preventDefault(); endEdit(); }
  };
  box.onblur = () => { if (!redrawing) setTimeout(() => { if (editing === l.id && !drag && !dialog.open && document.hasFocus() && document.activeElement !== $('edit')) { editing = null; const now = lineBy(l.id); if (now && !now.text.trim() && !now.photo) removeLine(now, wording); render(); } }, 250); };
  requestAnimationFrame(size);
  return box;
}
function editMove(how) {
  const l = lineBy(editing), box = $('edit');
  if (!l || !box) return;
  const caret = box.selectionStart;
  if (!{ out: moveOut, in: moveIn, up: moveUp, down: moveDown }[how](l)) return nudge('e-' + how);
  save(); render(); focusEdit(caret);
}
for (const how of ['out', 'in', 'up', 'down', 'aside', 'delete', 'done']) {
  const b = $('e-' + how);
  b.onpointerdown = b.onmousedown = e => e.preventDefault();
  b.onclick = () => {
    const l = lineBy(editing);
    if (how === 'done' || !l) return endEdit();
    if (how === 'delete') { editing = null; removeLine(l, wording && !l.text ? wording : null); render(); focusLine(); }
    else if (how === 'aside') { if (l.spurt) setAside(l); else if (!bringIn(l)) return nudge('e-aside'); editing = null; render(); focusLine(); }
    else editMove(how);
  };
}

/* ---------- Dragging by the dot: up and down to reorder, left and right to change what it sits under ---------- */
let drag = null;
const STEP = 26;   // one level of indent, matching the stylesheet
function startDrag(e, id) {
  if (e.button) return;
  e.preventDefault(); e.stopPropagation();
  if (editing) { endEdit(true); drawComposer(); }   // no redraw here: replacing the dot under a finger would end the drag
  const l = lineBy(id);
  if (!l) return;
  const group = new Set(branch(l).map(x => x.id)), rows = [...document.querySelectorAll('#view .ln')];
  for (const r of rows) r.classList.toggle('lifted', group.has(r.dataset.id));
  const me = rows.find(r => r.dataset.id === id);
  drag = { l, x: e.clientX, y: e.clientY, depth: +me.dataset.depth, rows: rows.filter(r => !group.has(r.dataset.id)), moved: false, to: null,
    mark: el('div', { className: 'drop', hidden: true }), scroll: 0 };
  $('view').append(drag.mark);
  drag.timer = setInterval(() => { if (drag.scroll) { $('view').scrollTop += drag.scroll; aim(drag.lastX, drag.lastY); } }, 16);
}
function aim(x, y) {
  drag.lastX = x; drag.lastY = y;
  const view = $('view'), box = view.getBoundingClientRect(), over = document.elementFromPoint(x, y);
  drag.scroll = y < box.top + 40 ? -7 : y > box.bottom - 40 && y < box.bottom ? 7 : 0;
  const pile = !!(over && over.closest('#pile'));
  $('pile').classList.toggle('over', pile);
  drag.mark.hidden = true; drag.to = pile ? { pile: true } : null;
  if (pile || !drag.rows.length) return;
  let best = null, gap = Infinity;
  for (const r of drag.rows) { const b = r.getBoundingClientRect(), d = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0; if (d < gap) { gap = d; best = r; } }
  const b = best.getBoundingClientRect(), mates = drag.rows.filter(r => r.dataset.spurt === best.dataset.spurt);
  const i = mates.indexOf(best) + (y > b.top + b.height / 2 ? 1 : 0), prev = mates[i - 1], next = mates[i];
  const depth = Math.max(next ? +next.dataset.depth : 0, Math.min(prev ? +prev.dataset.depth + 1 : 0, drag.depth + Math.round((x - drag.x) / STEP)));
  // Walk up from the row above to find the parent, and the sibling to land after.
  let parent = null, after = null;
  for (let j = i - 1; j >= 0; j--) {
    const d = +mates[j].dataset.depth;
    if (d === depth && !after) after = mates[j].dataset.id;
    if (d < depth) { parent = mates[j].dataset.id; break; }
  }
  drag.to = { spurt: best.dataset.spurt || null, parent, after };
  const edge = prev && (!next || best === prev) ? prev.getBoundingClientRect().bottom : next.getBoundingClientRect().top;
  drag.mark.style.top = edge - box.top + view.scrollTop - 1 + 'px';
  drag.mark.style.left = b.left - box.left + Math.min(depth, 6) * STEP + 'px';
  drag.mark.style.width = Math.max(60, b.width - Math.min(depth, 6) * STEP) + 'px';
  drag.mark.hidden = false;
}
function endDrag(drop) {
  if (!drag) return;
  const { l, to, moved, mark, timer } = drag;
  clearInterval(timer); mark.remove(); $('pile').classList.remove('over'); drag = null;
  if (drop && moved && to && lineBy(l.id) === l) {
    if (to.pile) { if (l.spurt) setAside(l); }
    else undoable(branch(l), 'Moved.', () => place(l, to.spurt, to.parent, to.after));
  }
  render(true);
  if (!moved && drop) startEdit(l.id); else focusLine();
}
addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
  drag.moved = true; aim(e.clientX, e.clientY);
});
addEventListener('pointerup', () => endDrag(true));
addEventListener('pointercancel', () => endDrag(false));

/* ---------- Drawing: a doodle at the head of each spurt, and a wobbly line out to every branch ---------- */
const hash = id => { let h = 7; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const HEADS = {
  doodle: [
    '<path d="M8 13 9 4l6 4h4l6-4 1 9c2 8-2 14-9 14S6 21 8 13z"/><path class="open" d="M12 15v1M21 15v1M15 19.500l2 1.500 2-1.500M4 18l5 1M4 23l5-1M30 18l-5 1M30 23l-5-1"/>',
    '<path d="M16 28C4 20 3 12 7 8c4-3 8 0 9 4 2-5 6-7 10-3 4 5 0 12-10 19z"/><path class="open" d="M9 12c0-1 1-2 2-2"/>',
    '<path d="M16 14C11 6 4 5 3 11c-1 7 6 9 13 4 7 5 14 3 13-4-1-6-8-5-13 3z"/><path d="M14 17 8 29M18 17l7 11"/><circle cx="16" cy="14.500" r="3"/>',
    '<path d="M10 13h12l1 8c0 5-3 8-7 8s-7-3-7-8z"/><path d="M3 14C4 5 11 2 16 3c6-1 12 3 13 11-9 3-18 3-26 0z"/><circle class="ink" cx="11" cy="9" r="1.200"/><circle class="ink" cx="19" cy="7.500" r="1.200"/><circle class="ink" cx="23" cy="11" r="1.200"/>'],
  stars: [
    '<path d="M21 3C10 2 3 10 5 19c2 8 12 12 21 6-8 0-12-5-12-11 0-5 3-9 7-11z"/><path class="open" d="M9 14c1-1 2-1 3 0M10 20c1 1 3 1 4 0"/>',
    '<path d="M16 2l4 9 10 1-8 7 3 10-9-5-9 5 3-10-8-7 10-1z"/><path class="open" d="M13 15v1M19 15v1M14 19c1 1 3 1 4 0"/>',
    '<circle cx="16" cy="16" r="7.500"/><path class="open" d="M16 1v4M16 27v4M1 16h4M27 16h4M5 5l3 3M24 24l3 3M27 5l-3 3M8 24l-3 3M13.500 14.500v1M18.500 14.500v1M14 18.500c1 1 3 1 4 0"/>'],
};
HEADS.scraps = ['<circle cx="16" cy="16" r="12"/><circle class="open" cx="16" cy="16" r="8.500"/><circle class="ink" cx="13" cy="13" r="1.200"/><circle class="ink" cx="19" cy="13" r="1.200"/><circle class="ink" cx="13" cy="19" r="1.200"/><circle class="ink" cx="19" cy="19" r="1.200"/>', HEADS.doodle[2], HEADS.doodle[1]];
const BUDS = {
  doodle: ['<path d="M5 17C6 7 15 4 27 5c1 12-4 21-14 20-5 0-8-4-8-8z"/><path class="open" d="M4 28c5-8 10-12 17-17"/>', '<path d="M16 27C6 20 5 13 9 9c3-2 6 0 7 4 1-5 5-6 8-3 4 4 0 11-8 17z"/>', '<circle cx="16" cy="16" r="8"/>'],
  scraps: ['<circle cx="16" cy="16" r="9"/><path class="open" d="M12 12l8 8M20 12l-8 8"/>'],
  stars: ['<path class="ink" d="M16 4c1 8 4 11 12 12-8 1-11 4-12 12-1-8-4-11-12-12 8-1 11-4 12-12z"/>', '<circle class="ink" cx="16" cy="16" r="5"/>'],
};
function mark(l, depth) {
  const set = (depth ? BUDS : HEADS)[document.documentElement.dataset.look] || BUDS.doodle;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.innerHTML = set[hash(l.id) % set.length];
  return svg;
}
// Draws the lines inside one spurt, measured from where its marks have landed on the page.
function thread(block) {
  const svg = block.querySelector('.threads'), box = block.getBoundingClientRect(), at = [];
  if (!svg || !box.width) return;
  const straight = document.documentElement.dataset.look === 'stars', out = [];
  for (const row of block.querySelectorAll('.ln')) {
    const m = row.querySelector('.dot svg').getBoundingClientRect(), depth = +row.dataset.depth;
    const x = m.left - box.left + m.width / 2, y = m.top - box.top + m.height / 2;
    at.length = depth;
    const p = at[depth - 1];
    if (p && straight) {
      const d = Math.hypot(x - p.lx, y - p.last) || 1, off = p.last === p.y ? p.r : 0;   // start at the edge of the mark, not across its face
      out.push(`M${p.lx + (x - p.lx) / d * off} ${p.last + (y - p.last) / d * off}L${x} ${y}`);
      p.last = y; p.lx = x;
    } else if (p) {
      // Every branch follows the same wavering stem down from its parent, so they overlap exactly, then turns out to its thought.
      const stem = t => p.x + Math.sin((t - p.y) / 21) * 1.4, turn = Math.max(p.y + p.r, y - 17);
      let d = `M${p.x} ${p.y + p.r}`;
      for (let t = p.y + p.r + 6; t < turn; t += 6) d += `L${stem(t)} ${t}`;
      out.push(d + `L${stem(turn)} ${turn}Q${p.x} ${y - 1} ${x - m.width / 2 - 1} ${y + hash(row.dataset.id) % 3 - 1}`);
    }
    at[depth] = { x, y, last: y, lx: x, r: m.height / 2 };
  }
  svg.innerHTML = out.map(d => `<path d="${d}"/>`).join('');
}
const rethread = new ResizeObserver(list => { for (const e of list) if (e.target.isConnected) thread(e.target); });

function lineRow({ l, depth }) {
  const on = editing === l.id;
  const dot = el('span', { className: 'dot', ariaHidden: 'true', onpointerdown: e => startDrag(e, l.id) }, mark(l, depth));
  dot.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
  const row = el('div', { className: 'ln' + (on ? ' on' : '') }, dot, on ? editBox(l) : el('span', { className: 'words', textContent: l.text }));
  row.dataset.id = l.id; row.dataset.spurt = l.spurt || ''; row.dataset.depth = depth;
  row.style.setProperty('--d', Math.min(depth, 6));
  row.style.setProperty('--tilt', (hash(l.id) % 5 - 2) * .45 + 'deg');
  if (l.photo) getPhoto(l.photo).then(src => src && row.append(el('img', { src, alt: '' })));
  return row;
}
function spurtBlock(s, live) {
  const t = tree(s.id);
  if (!t.length) return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'threads'); svg.setAttribute('aria-hidden', 'true');
  // Spurts take turns with the colors, so neighbors never match.
  const n = state.spurts.filter(x => x.started < s.started).length % 4 + 1;
  const block = el('section', { className: 'spurt t' + n + (live ? ' live' : '') }, svg, el('p', { className: 'caps', textContent: when(s.started) }), t.map(lineRow));
  rethread.observe(block);
  return block;
}
function catchRoom() {
  const out = [], old = state.spurts.filter(s => s.id !== here.spurt).sort((a, b) => a.started - b.started).slice(-20);
  let last = null;
  for (const s of old) { const b = spurtBlock(s, false); if (b) { out.push(b); last = s; } }
  const live = here.spurt && state.spurts.find(s => s.id === here.spurt), block = live && spurtBlock(live, true);
  if (block) out.push(block);
  else if (last) out.push(el('div', { className: 'row again' }, btn('Continue this one', () => { here.spurt = last.id; here.parent = null; touchHere(); render(); drawComposer(); focusLine(); }, 'link')));
  if (pileOpen) {
    const pile = tree(null);
    out.push(el('section', { className: 'spurt live pile t2' }, el('p', { className: 'caps', textContent: 'Loose pile' }),
      pile.length ? pile.map(lineRow) : el('p', { className: 'muted small', textContent: 'Nothing set aside yet.' })));
  }
  return out;
}
// Buttons beside the keyboard must never take the cursor away from the line.
const keep = (id, fn) => { const b = $(id); b.addEventListener('pointerdown', e => e.preventDefault()); b.addEventListener('click', () => { fn(); focusLine(); }); };
keep('tuck', tuck); keep('aside', aside);
keep('pile', () => { pileOpen = !pileOpen; render(); drawComposer(); });
keep('cam', () => {
  const input = $('photo');
  input.onchange = async () => {
    const f = input.files[0]; input.value = '';
    if (!f) return;
    try { const id = uid(); await putPhoto(id, await shrink(f)); here.photo = id; saveHere(); drawComposer(); focusLine(); }
    catch { notice('That picture would not open.'); }
  };
  input.click();
});
$('line').addEventListener('input', () => { growLine(); touchHere(); });
$('line').addEventListener('keydown', e => {
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enterLine(); }
  else if (e.key === 'Tab') { e.preventDefault(); if (e.shiftKey) stepOut(); else tuck(); }
  else if (e.key === 'Backspace' && !$('line').value && here.parent) { e.preventDefault(); stepOut(); }
});
$('view').addEventListener('click', e => {
  if (tab !== 'catch' || e.target.closest('button, a, input, textarea, .dot')) return;
  const row = e.target.closest('.ln');
  if (!row) { if (editing) endEdit(); else focusLine(); return; }
  // Put the cursor where the tap landed, when the browser can say where that is.
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(e.clientX, e.clientY);
  startEdit(row.dataset.id, r && r.startContainer.nodeType === 3 && row.contains(r.startContainer) ? r.startOffset : null);
});

/* ---------- Earlier: the ideas, focus, and put-away lists from before the Catch screen ---------- */
let tab = 'catch', sub = 'box', drawer = null;
const TABS = [['catch', 'Catch'], ['earlier', 'Earlier']];
const SUBS = [['box', 'Ideas'], ['candle', 'Focus'], ['mantel', 'Put away'], ['shop', 'Shop hours']];

function matchCard(m) {
  const card = el('button', { type: 'button', className: 'match' + (m.warm ? ' warm' : '') + (isCold(m) ? ' cold' : ''), onclick: () => openMatch(m) },
    el('span', { className: 'text', textContent: m.text }),
    el('span', { className: 'foot' }, el('span', { className: 'tag', textContent: m.warm ? 'Warm' : m.drawer || ago(m.made) }), mineTag(m)));
  if (m.photo) getPhoto(m.photo).then(src => src && card.prepend(el('img', { src, alt: '', loading: 'lazy' })));
  return card;
}

function candleRoom() {
  const c = lit(), out = [];
  if (flurry.length >= 3) {
    const caught = flurry.map(id => state.matches.find(m => m.id === id && m.status === 'box')).filter(Boolean);
    if (caught.length >= 3) out.push(el('section', { className: 'card center' },
      el('div', { className: 'band', textContent: 'A flurry of ' + caught.length }),
      el('p', { className: 'ital', textContent: 'They are all safe. Is one of them warmer than the rest?' }),
      el('ul', { className: 'list', style: 'text-align:left' }, caught.map(m => el('li', null,
        el('span', { className: 'grow', textContent: m.text }),
        btn('This one', () => { m.warm = true; flurry = []; save(); render(); notice('Marked warm. It will sit at the top of the box.'); }, 'link')))),
      el('div', { className: 'row', style: 'margin-top:16px' }, btn('None yet', () => { flurry = []; render(); }, 'btn quiet'))));
  }
  if (!c) {
    const warm = inBox().filter(m => !isCold(m)).sort((a, b) => b.warm - a.warm || b.touched - a.touched).slice(0, 4);
    out.push(el('section', { className: 'card center' },
      DOODLE.out(),
      el('h2', { textContent: 'Nothing is lit' }),
      el('p', { className: 'muted', textContent: warm.length ? 'Pick the match that is pulling at you. Only one burns at a time, and the rest will keep.'
        : 'Nothing is in focus. Pick one from Ideas when it will not leave you alone.' }),
      warm.length ? el('ul', { className: 'list', style: 'text-align:left;margin-top:14px' }, warm.map(m => el('li', null,
        el('button', { type: 'button', className: 'grow', textContent: m.text, onclick: () => openMatch(m) }),
        btn('Light it', () => light(m), 'link')))) : null));
    return out;
  }
  const head = out.length;
  const today = dayKey(), sat = c.sat.includes(today);
  const dots = el('div', { className: 'days', title: 'The last two weeks' });
  for (let i = 13; i >= 0; i--) { const k = dayKey(Date.now() - i * DAY); dots.append(el('i', { className: (c.sat.includes(k) ? 'on' : '') + (i ? '' : ' today') })); }
  const burning = daysSince(c.lit);
  const grow = () => { title.style.height = 'auto'; title.style.height = title.scrollHeight + 'px'; };
  const title = el('textarea', { className: 'field title-field', rows: 1, value: c.title, ariaLabel: 'What is burning',
    oninput: () => { title.value = title.value.replace(/\n/g, ' '); c.title = title.value; save(); grow(); } });
  requestAnimationFrame(grow);
  const why = el('input', { className: 'field', style: 'text-align:center', value: c.why, placeholder: 'Why this one, right now?', ariaLabel: 'Why this one', oninput: () => { c.why = why.value; save(); } });
  const notes = el('textarea', { className: 'field', value: c.notes, placeholder: 'Loose thoughts, scraps, the next sentence.', ariaLabel: 'Notebook', oninput: () => { c.notes = notes.value; save(); } });
  const add = el('input', { className: 'field', placeholder: 'The next little thing', ariaLabel: 'Add a next little thing', enterKeyHint: 'done' });
  const addStep = e => { e.preventDefault(); const t = add.value.trim(); if (!t) return; c.steps.push({ id: uid(), text: t, done: false }); save(); render(); document.querySelector('#steps input').focus(); };
  const feed = kindling(c);
  out.push(el('section', { className: 'card center' },
    el('div', { className: 'band', textContent: burning ? 'Burning ' + plural(burning, 'day') : 'Lit today' }),
    DOODLE.lit(), title, why, dots,
    el('p', { className: 'small muted', textContent: sat ? 'You sat with it today.' : 'No streaks here. Just the days you came by.' }),
    el('div', { className: 'row' }, btn(sat ? 'Undo today' : 'I sat with it today', () => {
      c.sat = sat ? c.sat.filter(k => k !== today) : [...c.sat, today]; save(); render();
    }, sat ? 'btn quiet' : 'btn'))));
  out.push(el('section', { className: 'card' },
    el('h3', { style: 'margin-top:0', textContent: 'Next little things' }),
    el('ul', { className: 'list' }, c.steps.map(s => el('li', { className: s.done ? 'done' : '' },
      el('button', { type: 'button', className: 'check', ariaLabel: s.done ? 'Not done' : 'Done', onclick: () => { s.done = !s.done; save(); render(); } }),
      el('span', { className: 'grow', textContent: s.text }),
      el('button', { type: 'button', className: 'x', textContent: '×', ariaLabel: 'Remove', onclick: () => { c.steps = c.steps.filter(x => x !== s); save(); render(); } })))),
    el('form', { id: 'steps', onsubmit: addStep }, add),
    el('h3', { textContent: 'Notebook' }), notes,
    el('div', { className: 'row', style: 'margin-top:14px' }, btn(c.riffs && c.riffs.length ? 'Riff some more (' + c.riffs.length + ' kept)' : 'Riff on it', () => riff(c), 'btn quiet')),
    feed.length ? el('h3', { textContent: 'Kindling' }) : null,
    feed.length ? el('div', { className: 'matches' }, feed.map(matchCard)) : null));
  out.push(el('div', { className: 'row' },
    btn('Set it on the mantel', async () => {
      if (!await ask('Set it down?', 'It is not quitting. It rests on the mantel, exactly as it is, until you relight it.', 'Set it down', 'Keep it burning')) return;
      c.status = 'mantel'; c.set = Date.now(); save(); render();
    }, 'btn quiet'),
    btn('It is finished', async () => {
      if (!await ask('Finished?', 'It moves to the mantel as a keepsake.', 'Yes, finished')) return;
      c.status = 'done'; c.set = Date.now(); save(); render(); notice('Finished. Look at you.');
    }, 'btn quiet')));
  const week = new Set(), mine = new Set();
  for (const x of state.candles) for (const k of x.sat) if (daysSince(new Date(k + 'T12:00').getTime() + 4 * 36e5) < 7) { week.add(k); if (x.mine === true) mine.add(k); }
  if (week.size) out.push(el('p', { className: 'ital', style: 'text-align:center;margin-top:22px',
    textContent: `This week you sat with something on ${plural(week.size, 'day')}. ${mine.size ? plural(mine.size, 'was', 'were') + ' just for you.' : 'None of it was just for you yet.'}` }));
  const [main, work, actions, tally] = out.splice(head);
  out.push(el('div', { className: 'cols' }, el("div", null, main, actions, tally), work));
  return out;
}

function boxRoom() {
  const all = inBox(), out = [];
  if (!all.length) return [el('section', { className: 'card center' }, DOODLE.box(), el('h2', { textContent: 'Nothing here' }),
    el('p', { className: 'muted', textContent: 'Idea cards from before the Catch screen show up here. New thoughts go in Catch.' }))];
  const used = state.drawers.filter(d => all.some(m => m.drawer === d));
  if (drawer && !used.includes(drawer)) drawer = null;
  if (used.length) out.push(el('div', { className: 'chips' }, [null, ...used].map(d => el('button', { type: 'button', className: 'chip', textContent: d || 'Everything',
    ariaPressed: String(drawer === d), onclick: () => { drawer = d; render(); } }))));
  const shown = all.filter(m => !drawer || m.drawer === drawer);
  const keep = shown.filter(m => !isCold(m)).sort((a, b) => b.warm - a.warm || b.made - a.made), cold = shown.filter(isCold);
  out.push(el('p', { className: 'caps', style: 'text-align:center;margin-bottom:14px', textContent: plural(keep.length, 'match', 'matches') + ' in the box' }));
  out.push(el('div', { className: 'matches' }, keep.map(matchCard)));
  if (cold.length) {
    out.push(el('h3', { textContent: 'Going cold' }),
      el('p', { className: 'small muted', textContent: `Untouched for ${COLD_DAYS} days or more. Keep the ones that still tug, and let the rest go without a second thought.` }),
      el('ul', { className: 'list' }, cold.map(m => el('li', null,
        el('button', { type: 'button', className: 'grow', textContent: m.text, onclick: () => openMatch(m) }),
        btn('Keep', () => { m.touched = Date.now(); save(); render(); }, 'link'),
        btn('Let go', () => { m.status = 'gone'; m.touched = Date.now(); save(); render(); }, 'link')))),
      el('div', { className: 'row', style: 'margin-top:14px' }, btn('Let them all go', async () => {
        if (!await ask('Let them all go?', plural(cold.length, 'cold match', 'cold matches') + ' will leave the box. You can still find them on the mantel.', 'Let them go')) return;
        cold.forEach(m => { m.status = 'gone'; m.touched = Date.now(); }); save(); render();
      }, 'btn quiet')));
  }
  return out;
}

function mantelRoom() {
  const resting = state.candles.filter(c => c.status === 'mantel'), done = state.candles.filter(c => c.status === 'done');
  const gone = state.matches.filter(m => m.status === 'gone').sort((a, b) => b.touched - a.touched);
  const out = [];
  if (!resting.length && !done.length && !gone.length) return [el('section', { className: 'card center' }, DOODLE.out(), el('h2', { textContent: 'An empty mantel' }),
    el('p', { className: 'muted', textContent: 'Candles you set down rest here until you want them again. Finished ones stay as keepsakes.' }))];
  const row = (c, action) => el('li', null,
    el('span', { className: 'grow' }, el('span', { textContent: c.title }), el('br'),
      el('span', { className: 'tag', textContent: (c.status === 'done' ? 'Finished ' : 'Set down ') + ago(c.set || c.lit) + ' · sat with it ' + plural(c.sat.length, 'day') })),
    mineTag(c), action);
  if (resting.length) out.push(el('section', { className: 'card' }, el('div', { className: 'band', textContent: 'Resting' }),
    el('ul', { className: 'list' }, resting.map(c => row(c, btn('Relight', () => relight(c), 'link'))))));
  if (done.length) out.push(el('section', { className: 'card' }, el('div', { className: 'band', textContent: 'Finished' }),
    el('ul', { className: 'list' }, done.map(c => row(c, btn('Read', () => readCandle(c), 'link'))))));
  if (gone.length) out.push(el('section', { className: 'card' }, el('div', { className: 'band', textContent: 'Let go' }),
    el('p', { className: 'small muted', style: 'text-align:center', textContent: 'Proof that you can have an idea and not owe it anything.' }),
    el('ul', { className: 'list' }, gone.slice(0, 40).map(m => el('li', null,
      el('span', { className: 'grow muted', textContent: m.text }),
      btn('Back in the box', () => { m.status = 'box'; m.touched = Date.now(); save(); render(); }, 'link')))),
    el('div', { className: 'row', style: 'margin-top:16px' }, btn('Sweep the ashes', async () => {
      if (!await ask('Sweep them away for good?', plural(gone.length, 'let-go match', 'let-go matches') + ' will be deleted. This cannot be undone.', 'Sweep')) return;
      gone.forEach(m => m.photo && dropPhoto(m.photo));
      state.matches = state.matches.filter(m => m.status !== 'gone'); save(); render();
    }, 'btn quiet'))));
  return out;
}
function readCandle(c) {
  show(el('h2', { textContent: c.title }), c.why && el('p', { className: 'ital', style: 'text-align:center', textContent: c.why }),
    c.steps.length ? el('ul', { className: 'list' }, c.steps.map(s => el('li', { className: s.done ? 'done' : '' }, el('span', { className: 'grow', textContent: s.text })))) : null,
    c.notes && el('p', { style: 'white-space:pre-wrap;margin-top:14px', textContent: c.notes }),
    el('div', { className: 'row' }, btn('Relight it', () => { hide(); relight(c); }, 'btn quiet'), btn('Done', hide)));
}

/* ---------- Shop hours ---------- */
function shopNow() {
  const s = state.shop, today = dayKey();
  if (s.day !== today) { s.day = today; s.used = 0; s.borrowed = 0; s.running = null; save(); }
  const spent = s.used + (s.running ? Date.now() - s.running : 0);
  const left = (s.cap + s.borrowed) * 60e3 - spent;
  if (s.running && left <= 0) { s.used = (s.cap + s.borrowed) * 60e3; s.running = null; save(); notice('The shop is closed for the day. It will keep.'); }
  return { left: Math.max(0, left), spent, open: !!s.running };
}
const clock = ms => { const m = Math.ceil(ms / 60e3); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
function shopRoom() {
  const s = state.shop, now = shopNow(), shut = now.left <= 0;
  return [el('section', { className: 'card center' },
    DOODLE.sign(now.open ? 'Open' : 'Closed'),
    el('p', { className: 'clock', id: 'clock', textContent: clock(now.left) }),
    el('p', { className: 'caps', textContent: shut ? 'Closed for the day' : 'Left of today\'s ' + (s.cap + s.borrowed) + ' minutes' }),
    el('p', { className: 'muted', style: 'margin-top:14px', textContent: shut ? 'Listings, messages, and tag audits will all still be there tomorrow. Go make something.'
      : now.open ? 'Taste calls, approvals, messages. Then close the laptop.' : 'Open it when you sit down to the business, and close it when you get up.' }),
    el('div', { className: 'row', style: 'margin-top:18px' },
      shut ? btn('Borrow 15 minutes', () => { s.borrowed += 15; save(); render(); }, 'btn quiet')
        : now.open ? btn('Close up for now', () => { s.used += Date.now() - s.running; s.running = null; save(); render(); })
        : btn('Open the shop', () => { s.running = Date.now(); save(); render(); }, 'btn red'))),
  el('div', { className: 'chips' }, el('span', { className: 'caps', style: 'align-self:center;margin-right:6px', textContent: 'Daily hours' }),
    [60, 90, 120].map(n => el('button', { type: 'button', className: 'chip', textContent: n + ' min', ariaPressed: String(s.cap === n), onclick: () => { s.cap = n; save(); render(); } })))];
}

/* ---------- Keeping (backup and drawers) ---------- */
async function exportAll() {
  const pics = {};
  for (const m of [...state.matches, ...state.lines]) if (m.photo) pics[m.photo] = await getPhoto(m.photo);
  state.backedUp = Date.now(); save();
  const name = 'spark-' + dayKey() + '.json';
  const file = new File([JSON.stringify({ app: 'matchbox', state, photos: pics })], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch { /* closed the share sheet */ }
  } else {
    const a = el('a', { href: URL.createObjectURL(file), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  keeping();
}
function importAll() {
  const input = $('file');
  input.onchange = async () => {
    const f = input.files[0]; input.value = '';
    if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); if (data.app !== 'matchbox' || !data.state || !Array.isArray(data.state.matches)) throw 0; }
    catch { return notice('That is not a Spark copy.'); }
    if (!await ask('Bring this copy back?', `It holds ${plural(data.state.matches.length, 'match', 'matches')} and ${plural(data.state.candles.length, 'candle')}, and replaces everything on this device.`, 'Replace')) return;
    for (const [id, src] of Object.entries(data.photos || {})) if (src) await putPhoto(id, src);
    state = Object.assign(fresh(), data.state); snap = new Map(); save(); render(); notice('Everything is back.');
  };
  input.click();
}
function keeping() {
  const drawers = el('input', { className: 'field', value: state.drawers.join(', '), ariaLabel: 'Drawers',
    onchange: () => { const d = [...new Set(drawers.value.split(',').map(s => s.trim()).filter(Boolean))]; if (d.length) { state.drawers = d; save(); } } });
  const look = document.documentElement.dataset.look;
  const pick = (label, options, current, set) => [el('p', { className: 'caps', textContent: label }),
    el('div', { className: 'chips' }, options.map(([v, text]) => el('button', { type: 'button', className: 'chip', textContent: text, ariaPressed: String(current === v),
      onclick: () => { set(v); savePrefs(); keeping(); } })))];
  show(el('h2', { textContent: 'Settings' }),
    pick('Start a new spurt after', [[10, '10 min away'], [30, '30 min'], [60, '1 hour'], [180, '3 hours']], prefs.gap, v => { prefs.gap = v; }),
    pick('Shop hours timer', [[false, 'Off'], [true, 'On']], prefs.shop, v => { prefs.shop = v; if (!v && sub === 'shop') sub = 'box'; }),
    el('p', { className: 'caps', textContent: 'The look' }),
    el('div', { className: 'chips' }, [['doodle', 'Doodle'], ['scraps', 'Scraps'], ['stars', 'Stars']].map(([id, label]) => el('button', { type: 'button', className: 'chip',
      textContent: label, ariaPressed: String(look === id), onclick: () => { document.documentElement.dataset.look = id; localStorage.setItem(KEY + '-look', id); keeping(); } }))),
    el('p', { className: 'caps', textContent: 'Categories, separated by commas' }), drawers,
    el('p', { className: 'caps', style: 'margin-top:24px', textContent: 'A copy for safekeeping' }),
    el('p', { className: 'small muted', style: 'text-align:center', textContent: (cfg.token ? 'Sync keeps your devices matched. A copy in Files is still a good habit. ' : 'Everything lives only on this device. Save a copy to Files now and then. ')
      + (state.backedUp ? 'Last copy saved ' + ago(state.backedUp) + '.' : 'No copy saved yet.') }),
    el('div', { className: 'row' }, btn('Save a copy', exportAll, 'btn quiet'), btn('Bring back a copy', importAll, 'btn quiet')),
    el('p', { className: 'caps', style: 'margin-top:24px', textContent: 'Sync between devices' }),
    el('p', { className: 'small muted', style: 'text-align:center', textContent: syncLine() }),
    cfg.token ? el('div', { className: 'row' },
      btn('Sync now', async () => { await syncNow(); keeping(); }, 'btn quiet'),
      btn('Copy the key', async () => { try { await navigator.clipboard.writeText(cfg.token); notice('Copied. Paste it into Spark on your other device.'); } catch { notice('Copying was blocked.'); } }, 'btn quiet'),
      btn('Turn off here', async () => {
        if (!await ask('Turn sync off on this device?', 'Nothing is deleted. This device just stops sending and receiving.', 'Turn off')) return keeping();
        cfg.token = ''; cfg.last = 0; sync.error = ''; saveCfg(); keeping();
      }, 'btn quiet'))
    : syncSetup(),
    el('div', { className: 'row' }, btn('Done', hide)));
}
function syncSetup() {
  const key = el('input', { className: 'field', type: 'password', placeholder: 'Paste your access key', ariaLabel: 'Access key', autocomplete: 'off', style: 'text-align:center' });
  const go = btn('Turn on sync', async () => {
    const token = key.value.trim();
    if (!token) return key.focus();
    go.disabled = true; go.textContent = 'Checking';
    cfg.token = token;
    let ok = false;
    try { check(await api('')); ok = true; }
    catch (e) { notice(!(e instanceof SyncError) ? 'Could not reach GitHub. Try again when you are online.' : e.message.includes('stopped') ? 'GitHub did not accept that key. Copy it again and paste the whole thing.' : e.message); }
    if (!ok) { cfg.token = ''; go.disabled = false; go.textContent = 'Turn on sync'; return; }
    saveCfg(); await syncNow(); keeping();
  });
  return el('div', null, key, el('div', { className: 'row' }, go));
}

/* ---------- Render ---------- */
function render(stay) {
  if (dialog.open || drag) return;
  if (editing && (tab !== 'catch' || !lineBy(editing))) editing = null;
  const now = shopNow();
  $('eyebrow').textContent = new Date(Date.now() - 4 * 36e5).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const catching = tab === 'catch';
  $('room').textContent = catching ? 'Catch' : SUBS.find(t => t[0] === sub)[1];
  const tabBtn = (id, label, onclick, cls) => el('button', { type: 'button', className: cls || '', ariaCurrent: tab === id ? 'page' : null, onclick },
    icon(ICON[id]), el('span', { textContent: label }));
  $('tabs').replaceChildren(el('div', { className: 'mark', textContent: 'S', ariaHidden: 'true' }),
    ...TABS.map(([id, label]) => tabBtn(id, label, () => { if (tab !== id) { tab = id; render(); if (catching) $('view').scrollTop = 0; focusLine(); } })),
    tabBtn('keeping', 'Settings', keeping, 'keep' + (sync.error && sync.error !== 'offline' ? ' alert' : '')));
  $('composer').hidden = !catching;
  const view = $('view');
  if (catching) {
    view.className = 'room-catch';
    const top = view.scrollTop;
    redrawing = true; view.replaceChildren(...catchRoom().filter(Boolean)); redrawing = false;
    document.querySelectorAll('.spurt').forEach(thread);
    drawComposer();
    view.scrollTop = editing || stay === true ? top : view.scrollHeight;
    return;
  }
  view.className = 'room-' + sub;
  const subs = SUBS.filter(([id]) => id !== 'shop' || prefs.shop);
  view.replaceChildren(el('div', { className: 'chips subs' }, subs.map(([id, label]) => el('button', { type: 'button', className: 'chip',
      textContent: id === 'shop' && now.open ? clock(now.left) + ' left' : label, ariaPressed: String(sub === id), onclick: () => { sub = id; render(); view.scrollTop = 0; } }))),
    ...({ candle: candleRoom, box: boxRoom, mantel: mantelRoom, shop: shopRoom })[sub]().filter(Boolean));
}
setInterval(() => {
  const was = state.shop.running, now = shopNow();
  if (was && !state.shop.running) return render();
  if (!now.open) return;
  const c = $('clock'); if (c) c.textContent = clock(now.left);
}, 15000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) touchHere();
  else { arrive(); if (!typing()) render(); focusLine(); }
  syncNow();
});
// Keep the line and its two buttons sitting on top of the keyboard, whatever the keyboard's height.
const vv = window.visualViewport;
// Installed on an iPhone, the page can be measured short by the height of the status bar, which leaves a dead strip under
// the tabs. When the gap to the real screen is only about that big, fill it.
function fullHeight() {
  if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) return innerHeight;
  const tall = innerHeight > innerWidth, long = Math.max(screen.width, screen.height), short = Math.min(screen.width, screen.height);
  const real = tall ? long : short, gap = real - innerHeight;
  return gap > 0 && gap <= 64 ? real : innerHeight;
}
function fit() {
  if (!vv) return;
  const kb = vv.height < innerHeight - 120;
  document.documentElement.style.setProperty('--vh', (kb ? vv.height : fullHeight()) + 'px');
  document.documentElement.classList.toggle('kb', kb);
  scrollTo(0, 0);
  if (tab !== 'catch' || drag) return;
  if (editing) { const row = document.querySelector('.ln.on'); if (row) row.scrollIntoView({ block: 'nearest' }); }
  else $('view').scrollTop = $('view').scrollHeight;
}
if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
addEventListener('online', syncNow);
$('view').addEventListener('focusout', () => setTimeout(() => { if (sync.stale) refresh(); }, 80));
setInterval(() => { if (!document.hidden) syncNow(); }, 120e3);

arrive();
render();
focusLine();
syncNow();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
