(() => {
'use strict';
const $ = id => document.getElementById(id);
const page = $('page'), mirror = $('mirror'), root = document.documentElement, body = document.body;
const KINDS = [['page', 'Pages'], ['character', 'Characters'], ['note', 'Notes']];
const CHARACTER = ['Looks like', 'Wants', 'Afraid of', 'Hiding', 'How they talk', 'Ties to others'].map(s => s + ':\n\n\n').join('');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k != null));
  return n;
}
const btn = (text, onclick, props) => el('button', { type: 'button', textContent: text, onclick, ...props });

/* ---------- Storage ---------- */
let db;
function openDb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open('october-typewriter', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }); r.result.createObjectStore('docs', { keyPath: 'id' }); };
    r.onsuccess = () => { db = r.result; db.onclose = () => { db = null; }; ok(db); };
    r.onerror = () => no(r.error);
  });
}
async function tx(mode, work) {
  const run = async () => {
    if (!db) await openDb();
    return new Promise((ok, no) => {
      const t = db.transaction(['projects', 'docs'], mode);
      const out = work(t);
      t.oncomplete = () => ok(out);
      t.onerror = t.onabort = () => no(t.error);
    });
  };
  // iPadOS sometimes drops the connection while the app is in the background; reopen once.
  try { return await run(); } catch { db = null; return run(); }
}
const loadAll = () => tx('readonly', t => [t.objectStore('projects').getAll(), t.objectStore('docs').getAll()]).then(r => r.map(x => x.result));

const projects = new Map(), docs = new Map();
const dirty = new Map(); // id -> [store, record]
let writing = []; // the batch on its way to storage right now
let pumping = false;
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('october-typewriter') : null;

function save(store, rec) { dirty.set(rec.id, [store, rec]); pump(); }
// Always later than the copy it replaces, even if two devices' clocks disagree.
const stamp = x => { x.updated = Math.max(Date.now(), (x.updated || 0) + 1); };
const saveDoc = d => { stamp(d); save('docs', d); syncSoon(); };
const saveProject = p => { stamp(p); save('projects', p); syncSoon(); };
async function pump() {
  if (pumping) return;
  pumping = true;
  while (dirty.size) {
    const batch = writing = [...dirty.values()];
    dirty.clear();
    try {
      await tx('readwrite', t => { for (const [s, r] of batch) t.objectStore(s).put(r); });
      if (failed) { failed = false; notice(''); }
      channel?.postMessage(1);
    } catch {
      for (const b of batch) if (!dirty.has(b[1].id)) dirty.set(b[1].id, b);
      failed = true;
      notice('Your writing isn’t being saved right now. Keep this open and copy your words somewhere safe.', true);
      setTimeout(pump, 3000);
      break;
    }
  }
  writing = [];
  pumping = false;
}
// If the app closes mid-save, stash the unfinished part synchronously and pick it up next time.
const STASH = 'october-typewriter-unsaved';
function stash() {
  const left = new Map([...writing, ...dirty.values()].map(b => [b[1].id, b]));
  if (left.size) try { localStorage.setItem(STASH, JSON.stringify([...left.values()])); } catch {}
}
function unstash() {
  try {
    for (const [store, rec] of JSON.parse(localStorage.getItem(STASH)) || []) {
      const map = store === 'docs' ? docs : projects;
      if (!(map.get(rec.id)?.updated >= rec.updated)) { map.set(rec.id, rec); save(store, rec); }
    }
  } catch {}
  const clear = () => (pumping || dirty.size) ? setTimeout(clear, 200) : localStorage.removeItem(STASH);
  clear();
}
let failed = false, noticeTimer;
function notice(text, stay) {
  clearTimeout(noticeTimer);
  $('notice').textContent = text;
  $('notice').hidden = !text;
  if (text && !stay) noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5000);
}
// The app open in two windows: pick up what the other one wrote.
if (channel) channel.onmessage = async () => {
  const [ps, ds] = await loadAll();
  if (dirty.size) return;
  fill(ps, ds);
  refresh();
};
// Where the cursor belongs after text was changed elsewhere: stay beside the same words.
function follow(before, after, at) {
  let i = 0;
  while (i < at && before[i] === after[i]) i++;
  return i === at && at < before.length ? at : Math.max(i, at + after.length - before.length);
}
// Writing changed somewhere other than under your hands: show it without moving the page.
function refresh() {
  const d = docs.get(ui.active);
  if (!live(d)) return fallback();
  if (page.value !== d.body) { const s = follow(page.value, d.body, page.selectionStart), top = page.scrollTop; page.value = d.body; page.setSelectionRange(s, s); page.scrollTop = top; }
  if (isOpen()) render();
}
function fill(ps, ds) {
  projects.clear(); docs.clear();
  for (const p of ps) projects.set(p.id, p);
  for (const d of ds) docs.set(d.id, d);
}

/* ---------- Small remembered things ---------- */
const ui = Object.assign({ tabs: [], active: null, carets: {}, expanded: [], dark: 'auto', size: 19, sound: false, spelling: false, backedUp: 0 },
  (() => { try { return JSON.parse(localStorage.getItem('october-typewriter')) || {}; } catch { return {}; } })());
const saveUi = () => { try { localStorage.setItem('october-typewriter', JSON.stringify(ui)); } catch {} };
const night = matchMedia('(prefers-color-scheme: dark)');
night.addEventListener('change', () => applyUi());
function applyUi() {
  const dark = ui.dark === 'on' || (ui.dark === 'auto' && night.matches);
  root.dataset.paper = dark ? 'dusk' : 'day';
  root.style.setProperty('--size', ui.size + 'px');
  document.querySelector('meta[name=theme-color]').content = dark ? '#323031' : '#eee7e0';
  page.spellcheck = ui.spelling;
}

/* ---------- Asking about the writing ---------- */
const live = d => !!d && !d.trashed && !!projects.get(d.project) && !projects.get(d.project).trashed;
const byOrder = (a, b) => a.order - b.order;
const liveProjects = () => [...projects.values()].filter(p => !p.trashed).sort(byOrder);
const docsIn = (pid, kind) => [...docs.values()].filter(d => d.project === pid && !d.trashed && (!kind || d.kind === kind)).sort(byOrder);
const words = s => (s.match(/[^\s]*[\p{L}\p{N}][^\s]*/gu) || []).length;
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const titleOf = d => d.title || (d.body.match(/\S.*/) || [''])[0].replace(/\*/g, '').trim().slice(0, 60) || 'Blank page';
const nextOrder = list => list.reduce((m, x) => Math.max(m, x.order), 0) + 1;

/* ---------- The page ---------- */
function rememberCaret() {
  if (ui.active) ui.carets[ui.active] = [page.selectionStart, page.selectionEnd];
}
function show(id, sel) {
  rememberCaret();
  const d = docs.get(id);
  ui.active = id;
  if (!ui.tabs.includes(id)) ui.tabs.push(id);
  page.value = d.body;
  const [s, e] = sel || ui.carets[id] || [d.body.length, d.body.length];
  page.setSelectionRange(s, e);
  page.placeholder = docs.size === 1 ? 'Begin anywhere.\n\nEverything else is tucked behind the small mark in the corner.' : '';
  holdLine();
  document.title = 'Typewriter';
  saveUi();
}
// Keep the line being typed at one fixed height, the way paper moves through a typewriter.
function holdLine() {
  const spot = el('span', { textContent: '\u200b' });
  mirror.replaceChildren(page.value.slice(0, page.selectionEnd), spot);
  page.scrollTop = spot.offsetTop - root.style.getPropertyValue('--h').replace('px', '') * .42;
}
let asked = false;
page.addEventListener('input', () => {
  const d = docs.get(ui.active);
  if (!d) return;
  d.body = page.value;
  saveDoc(d);
  body.classList.add('typing');
  holdLine();
  if (!asked) { asked = true; navigator.storage?.persist?.().catch(() => {}); }
});
page.addEventListener('beforeinput', e => {
  if (ui.sound && /^(insert|delete)/.test(e.inputType)) click(e.inputType === 'insertLineBreak');
});
page.addEventListener('keydown', e => {
  if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); document.execCommand('insertText', false, '\t'); }
});
const wake = () => body.classList.remove('typing');
addEventListener('pointerdown', wake);
addEventListener('pointermove', e => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) wake(); });

let audio;
function click(heavy) {
  audio ||= new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state !== 'running') audio.resume();
  const len = heavy ? .09 : .035, rate = audio.sampleRate, buf = audio.createBuffer(1, rate * len, rate), ch = buf.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / ch.length, 5);
  const src = audio.createBufferSource(), low = audio.createBiquadFilter(), vol = audio.createGain();
  src.buffer = buf; low.type = 'lowpass'; low.frequency.value = heavy ? 500 : 1300 + Math.random() * 500; vol.gain.value = heavy ? .35 : .2;
  src.connect(low).connect(vol).connect(audio.destination); src.start();
}

/* ---------- Room for the on-screen keyboard ---------- */
function fit() {
  const v = window.visualViewport;
  // While someone pinch-zooms, leave the page alone.
  if (v && v.scale > 1.01) return;
  root.style.setProperty('--h', Math.round(v ? v.height : innerHeight) + 'px');
  $('app').style.top = (v ? v.offsetTop : 0) + 'px';
}
let lastH = '';
function refit() {
  fit();
  const h = root.style.getPropertyValue('--h') + innerWidth;
  if (h !== lastH) { lastH = h; holdLine(); }
}
(window.visualViewport || window).addEventListener('resize', refit);
window.visualViewport?.addEventListener('scroll', fit);

/* ---------- Drawer ---------- */
const isOpen = () => body.classList.contains('open');
function drawer(open) {
  body.classList.toggle('open', open);
  $('drawer').inert = $('tabs').inert = !open;
  page.inert = open;
  $('mark').setAttribute('aria-expanded', open);
  $('mark').setAttribute('aria-label', open ? 'Back to the page' : 'Show your writing');
  wake();
  if (open) {
    page.blur();
    rememberCaret();
    $('search').value = '';
    const pid = docs.get(ui.active)?.project;
    if (pid && !ui.expanded.includes(pid)) ui.expanded.push(pid);
    render();
    $('list').querySelector('.item.on')?.scrollIntoView({ block: 'nearest' });
    $('mark').focus({ preventScroll: true });
  } else { saveUi(); page.focus({ preventScroll: true }); }
}
const go = (id, sel) => { show(id, sel); drawer(false); holdLine(); };

function render() { renderTabs(); renderList(); renderFoot(); }
function renderTabs() {
  ui.tabs = ui.tabs.filter(id => live(docs.get(id)));
  $('tabs').replaceChildren(...ui.tabs.map(id => {
    const t = titleOf(docs.get(id)), on = id === ui.active;
    const b = btn(t, () => go(id));
    if (on) b.setAttribute('aria-current', 'page');
    return el('div', { className: 'tab' + (on ? ' on' : '') }, b, btn('×', () => closeTab(id), { className: 'x', ariaLabel: `Close ${t}` }));
  }), btn('New page', () => create('page', docs.get(ui.active).project)));
  $('tabs').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function closeTab(id) {
  const i = ui.tabs.indexOf(id);
  ui.tabs.splice(i, 1);
  if (id === ui.active) {
    const next = ui.tabs[Math.min(i, ui.tabs.length - 1)];
    next ? show(next) : fallback();
  }
  saveUi(); render();
}
function renderList() {
  const q = $('search').value.trim();
  if (q) return renderHits(q);
  const list = liveProjects().map(p => {
    const open = ui.expanded.includes(p.id);
    const head = btn(p.name, () => { ui.expanded = open ? ui.expanded.filter(x => x !== p.id) : [...ui.expanded, p.id]; saveUi(); renderList(); });
    head.setAttribute('aria-expanded', open);
    const box = el('section', { className: 'project' }, el('div', { className: 'item' }, head, more(p.name, () => projectMenu(p))));
    if (open) {
      const inside = el('div', { className: 'inside' });
      const groups = KINDS.map(([k, label]) => [label, docsIn(p.id, k)]).filter(g => g[1].length);
      for (const [label, ds] of groups) {
        if (label !== 'Pages') inside.append(el('h3', { textContent: label }));
        for (const d of ds) {
          const b = btn(titleOf(d), () => go(d.id));
          if (d.id === ui.active) b.setAttribute('aria-current', 'page');
          inside.append(el('div', { className: 'item' + (d.id === ui.active ? ' on' : '') }, b, more(titleOf(d), () => docMenu(d))));
        }
      }
      inside.append(el('div', { className: 'add' }, btn('+ Page', () => create('page', p.id)), btn('+ Character', () => create('character', p.id)), btn('+ Note', () => create('note', p.id))));
      box.append(inside);
    }
    return box;
  });
  $('list').replaceChildren(...list);
}
const more = (name, f) => btn('···', f, { className: 'more', ariaLabel: `Options for ${name}` });
function renderHits(q) {
  const needle = q.toLowerCase(), hits = [];
  for (const d of docs.values()) {
    if (!live(d)) continue;
    const at = d.body.toLowerCase().indexOf(needle), inTitle = titleOf(d).toLowerCase().includes(needle);
    if (at < 0 && !inTitle) continue;
    const from = Math.max(0, at - 30);
    const snip = at < 0 ? '' : (from ? '…' : '') + d.body.slice(from, at + q.length + 50).replace(/\s+/g, ' ');
    hits.push(el('button', { type: 'button', className: 'hit', onclick: () => go(d.id, at < 0 ? null : [at, at + q.length]) },
      titleOf(d), el('small', { textContent: projects.get(d.project).name + (snip ? ': ' + snip : '') })));
  }
  $('list').replaceChildren(...(hits.length ? hits : [el('p', { className: 'quiet', textContent: `Nothing found for “${q}”.` })]));
}
function renderFoot() {
  const d = docs.get(ui.active), p = projects.get(d.project);
  const all = docsIn(p.id, 'page').reduce((n, x) => n + words(x.body), 0);
  $('count').textContent = `${plural(words(d.body), 'word')} here, ${all.toLocaleString()} in ${p.name}`;
  $('backed').textContent = sync.token ? syncStatus() : ui.backedUp ? 'Last backup: ' + new Date(ui.backedUp).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : 'Not backed up yet';
}

/* ---------- Dialogs ---------- */
const dlg = $('dialog');
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
function openDialog(title, ...kids) {
  dlg.replaceChildren(el('h2', { textContent: title, id: 'dlg-title' }), ...kids);
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  if (!dlg.open) dlg.showModal();
}
const menu = (title, items) => openDialog(title, el('div', { className: 'menu' }, ...items.filter(Boolean).map(([t, f]) => btn(t, () => { dlg.close(); f(); })), btn('Cancel', () => dlg.close())));
function ask(title, value, action, done, allowBlank) {
  const input = el('input', { value, ariaLabel: title, autocomplete: 'off', maxLength: 200 });
  const form = el('form', {}, input, el('div', { className: 'end' }, btn('Cancel', () => dlg.close()), el('button', { textContent: action })));
  form.onsubmit = e => { e.preventDefault(); const v = input.value.trim(); if (!v && !allowBlank) return input.focus(); dlg.close(); done(v); };
  openDialog(title, form);
  input.focus(); input.select();
}
const confirmThen = (title, text, action, f) => openDialog(title, el('p', { textContent: text }), el('div', { className: 'end' }, btn('Cancel', () => dlg.close()), btn(action, () => { dlg.close(); f(); })));

/* ---------- Making, moving, removing ---------- */
function addDoc(kind, project, title = '', text = '') {
  const d = { id: uid(), project, kind, title, body: text, order: nextOrder(docsIn(project, kind)), created: Date.now() };
  docs.set(d.id, d); saveDoc(d);
  return d;
}
function addProject(name) {
  const p = { id: uid(), name, order: nextOrder([...projects.values()]) };
  projects.set(p.id, p); saveProject(p);
  return p;
}
function create(kind, pid) {
  if (kind === 'character') return ask('Who are they?', '', 'Add', name => go(addDoc(kind, pid, name, CHARACTER).id, [12, 12]));
  go(addDoc(kind, pid).id);
}
function shift(list, x, by, put) {
  const i = list.indexOf(x), j = i + by;
  list.splice(i, 1); list.splice(j, 0, x);
  list.forEach((y, n) => { if (y.order !== n + 1) { y.order = n + 1; put(y); } });
  render();
}
// After something is removed, make sure there is still a page in the machine.
function fallback() {
  if (ui.active && !live(docs.get(ui.active))) ui.active = null;
  ui.tabs = ui.tabs.filter(id => live(docs.get(id)));
  if (!ui.active || !ui.tabs.includes(ui.active)) {
    const pid = docs.get(ui.active)?.project;
    const next = ui.tabs.at(-1);
    if (next) show(next);
    else {
      const p = projects.get(pid) || liveProjects()[0] || addProject('My writing');
      const blank = docsIn(p.id, 'page').find(d => !d.body && !d.title);
      show((blank || addDoc('page', p.id)).id);
    }
  }
  if (isOpen()) render();
}
function docMenu(d) {
  const list = docsIn(d.project, d.kind), i = list.indexOf(d);
  menu(titleOf(d), [
    ['Rename', () => ask('Rename', d.title || (titleOf(d) === 'Blank page' ? '' : titleOf(d)), 'Save', v => { d.title = v; saveDoc(d); render(); }, true)],
    i > 0 && ['Move up', () => shift(list, d, -1, saveDoc)],
    i < list.length - 1 && ['Move down', () => shift(list, d, 1, saveDoc)],
    liveProjects().length > 1 && ['Move to another project', () => menu('Move to', liveProjects().filter(p => p.id !== d.project).map(p => [p.name, () => {
      d.order = nextOrder(docsIn(p.id, d.kind)); d.project = p.id; saveDoc(d);
      if (!ui.expanded.includes(p.id)) ui.expanded.push(p.id);
      render();
    }]))],
    ['Duplicate', () => { addDoc(d.kind, d.project, titleOf(d) + ' (copy)', d.body); render(); }],
    ['Export', () => exportAs(titleOf(d), [d])],
    ['Delete', () => { d.trashed = Date.now(); saveDoc(d); fallback(); notice('Moved to Recently deleted, in Settings.'); }],
  ]);
}
function projectMenu(p) {
  const list = liveProjects(), i = list.indexOf(p), pages = docsIn(p.id, 'page');
  menu(p.name, [
    ['Rename', () => ask('Rename', p.name, 'Save', v => { p.name = v; saveProject(p); render(); })],
    i > 0 && ['Move up', () => shift(list, p, -1, saveProject)],
    i < list.length - 1 && ['Move down', () => shift(list, p, 1, saveProject)],
    pages.length && ['Export all pages', () => exportAs(p.name, pages)],
    ['Delete', () => { p.trashed = Date.now(); saveProject(p); fallback(); notice('Moved to Recently deleted, in Settings.'); }],
  ]);
}
function trash() {
  const gone = [...[...projects.values()].filter(p => p.trashed).map(p => [p, 'project']),
    ...[...docs.values()].filter(d => d.trashed && !projects.get(d.project)?.trashed).map(d => [d, 'doc'])].sort((a, b) => b[0].trashed - a[0].trashed);
  if (!gone.length) return openDialog('Recently deleted', el('p', { textContent: 'Nothing here.' }), el('div', { className: 'end' }, btn('Done', () => dlg.close())));
  openDialog('Recently deleted', el('p', { textContent: 'Tap anything to put it back. It all stays here until you empty it.' }),
    el('div', { className: 'menu' }, ...gone.map(([x, type]) => btn(type === 'project' ? `${x.name} (whole project)` : titleOf(x), () => {
      delete x.trashed;
      type === 'project' ? saveProject(x) : saveDoc(x);
      render(); trash();
    }))),
    el('div', { className: 'end' }, btn('Empty', () => confirmThen('Delete these for good?', 'This can’t be undone.', 'Delete for good', emptyTrash)), btn('Done', () => dlg.close())));
}
async function emptyTrash() {
  const ps = [...projects.values()].filter(p => p.trashed).map(p => p.id);
  const ds = [...docs.values()].filter(d => d.trashed || ps.includes(d.project)).map(d => d.id);
  try {
    await tx('readwrite', t => { ps.forEach(id => t.objectStore('projects').delete(id)); ds.forEach(id => t.objectStore('docs').delete(id)); });
  } catch { return notice('That didn’t work. Nothing was removed.'); }
  for (const id of [...ps, ...ds]) { projects.delete(id); docs.delete(id); dirty.delete(id); delete ui.carets[id]; if (sync.seen[id]) sync.gone[id] = Date.now(); }
  saveSync(); syncSoon();
  saveUi(); channel?.postMessage(1); render();
}

/* ---------- Files out and in ---------- */
async function give(name, type, text) {
  const file = new File([text], name, { type });
  // On iPad the share sheet offers Save to Files; elsewhere it just downloads.
  if (navigator.maxTouchPoints > 1 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}
const safeName = s => s.replace(/[\\/:*?"<>|\n]+/g, ' ').trim().slice(0, 80) || 'Untitled';
async function backup() {
  const data = JSON.stringify({ app: 'october-typewriter', version: 1, projects: [...projects.values()], docs: [...docs.values()] }, null, 1);
  const n = new Date(), day = [n.getFullYear(), n.getMonth() + 1, n.getDate()].map(x => String(x).padStart(2, '0')).join('-');
  if (await give(`Typewriter backup ${day}.json`, 'application/json', data)) { ui.backedUp = Date.now(); saveUi(); renderFoot(); }
}
function rtfText(s) {
  const esc = s.replace(/[\\{}]/g, '\\$&')
    .replace(/(^|[^\p{L}\p{N}*_])([*_])(?=[^\s*_])([^\n*_]*[^\s*_])\2(?![\p{L}\p{N}*_])/gmu, '$1{\\i $3}');
  return esc.replace(/\t/g, '\\tab ').replace(/\n/g, '\\par\n').replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0) << 16 >> 16}?`);
}
function exportRtf(name, ds) {
  // A page that was never named already begins with its own title line.
  const parts = ds.map(d => (d.title ? `{\\b ${rtfText(d.title)}}\\par\\par\n` : '') + rtfText(d.body));
  give(safeName(name) + '.rtf', 'application/rtf', `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\froman Times New Roman;}}\\f0\\fs24\\sl480\\slmult1\n${parts.join('\\par\\page\n')}\n}`);
}
function exportTxt(name, ds) {
  give(safeName(name) + '.txt', 'text/plain', ds.map(d => (d.title ? d.title + '\n\n' : '') + d.body.trimEnd()).join('\n\n\n') + '\n');
}
const exportAs = (name, ds) => menu(`Export ${name}`, [
  ['For Word, Pages, or Google Docs', () => exportRtf(name, ds)],
  ['Plain text', () => exportTxt(name, ds)],
]);
function exportMenu() {
  const d = docs.get(ui.active), p = projects.get(d.project), pages = docsIn(p.id, 'page');
  menu('Export', [
    [`This page: ${titleOf(d)}`, () => exportAs(titleOf(d), [d])],
    pages.length && [`All pages in ${p.name}`, () => exportAs(p.name, pages)],
    ['Everything, as a backup', backup],
  ]);
}
const okStr = x => typeof x === 'string';
$('file').onchange = async e => {
  let pagesIn = 0, bad = 0, last;
  const home = docs.get(ui.active).project;
  for (const f of e.target.files) {
    const text = await f.text();
    if (!/\.json$/i.test(f.name)) { addDoc('page', home, f.name.replace(/\.\w+$/, ''), text.replace(/\r\n?/g, '\n')); pagesIn++; continue; }
    let data;
    try { data = JSON.parse(text); } catch {}
    if (data?.app !== 'october-typewriter' || !Array.isArray(data.projects) || !Array.isArray(data.docs)) { bad++; continue; }
    // Merge: whichever copy of a page was edited most recently wins, and nothing here is removed.
    for (const p of data.projects) if (okStr(p?.id) && okStr(p.name) && !(projects.get(p.id)?.updated >= p.updated)) { p.order = +p.order || 1; projects.set(p.id, p); save('projects', p); delete sync.gone[p.id]; }
    for (const d of data.docs) if (okStr(d?.id) && okStr(d.body) && okStr(d.title) && KINDS.some(k => k[0] === d.kind) && projects.has(d.project) && !(docs.get(d.id)?.updated >= d.updated)) { d.order = +d.order || 1; docs.set(d.id, d); save('docs', d); delete sync.gone[d.id]; pagesIn++; }
    last = true;
  }
  e.target.value = '';
  syncSoon();
  dlg.close();
  if (live(docs.get(ui.active))) page.value = docs.get(ui.active).body;
  fallback(); render();
  notice(bad ? 'That file isn’t a Typewriter backup or a plain text file.' : pagesIn ? `Brought in ${plural(pagesIn, 'page')}.` : last ? 'You already have everything in that backup.' : '');
};

/* ---------- Sync, through a private GitHub repository ----------
   Each page or project is one small file. `seen` remembers what this device and the
   repository last agreed on, which is how we tell who changed what since then.
   If both changed the same page, both versions are kept. */
const REPO = 'typewriter-sync', SYNC = 'october-typewriter-sync', API = 'https://api.github.com';
let sync, syncTimer, syncing = false, syncAgain = false, problem = '';
function loadSync() {
  let old = {};
  try { old = JSON.parse(localStorage.getItem(SYNC)) || {}; } catch {}
  sync = { token: '', path: '', branch: '', head: '', at: 0, seen: {}, gone: {}, pending: {}, ...old };
}
loadSync();
const saveSync = () => { try { localStorage.setItem(SYNC, JSON.stringify(sync)); } catch {} };
function hash(s) { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = a * 33 ^ c; b = b * 31 + c | 0; } return s.length + '.' + (a >>> 0) + '.' + (b >>> 0); }
const textOf = x => x.body ?? '';
const mark = (x, sha) => ({ sha, updated: x.updated, b: hash(textOf(x)) });

class SyncError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function gh(path, { method = 'GET', body, raw, token = sync.token } = {}) {
  const res = await fetch(API + path, { method, cache: 'no-store', body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' } });
  if (!res.ok) throw new SyncError(res.status, path);
  return raw ? res.text() : res.json();
}
const goodId = id => okStr(id) && /^[\w-]{1,64}$/.test(id);
function readRemote(text, id) {
  let x; try { x = JSON.parse(text); } catch { return null; }
  if (!x || x.id !== id || !Number.isFinite(x.updated)) return null;
  if (x.gone) return x;
  if (x.type === 'project') return okStr(x.name) && Number.isFinite(x.order) ? x : null;
  return okStr(x.body) && okStr(x.title) && okStr(x.project) && Number.isFinite(x.order) && KINDS.some(k => k[0] === x.kind) ? x : null;
}
const isProject = x => projects.get(x.id) === x;
const writeRemote = x => JSON.stringify({ type: isProject(x) ? 'project' : 'doc', ...x }, null, 1);
const mapFor = x => x.type === 'project' ? [projects, 'projects'] : [docs, 'docs'];
const blank = x => !isProject(x) && !x.body && !x.title;
// A blank page that never went anywhere isn't worth sending.
const needsPush = x => goodId(x.id) && (sync.seen[x.id] ? sync.seen[x.id].updated !== x.updated : !blank(x));
const toPush = () => [...projects.values(), ...docs.values()].filter(needsPush);

function syncSoon() { if (!sync.token) return; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 6000); }
async function syncNow() {
  if (!sync.token) return;
  if (syncing) { syncAgain = true; return; }
  if (!navigator.onLine) return;
  syncing = true;
  clearTimeout(syncTimer);
  const once = async () => { for (let i = 0; i < 4; i++) if (await syncOnce()) return; throw new SyncError(409, 'busy'); };
  try {
    if (navigator.locks) await navigator.locks.request(SYNC, once); else await once();
    problem = ''; sync.at = Date.now(); saveSync();
  } catch (e) {
    problem = !(e instanceof SyncError) ? 'offline' : e.status === 401 ? 'key' : e.status === 404 || e.status === 403 ? 'access' : 'later';
  }
  syncing = false;
  if (isOpen()) renderFoot();
  if (syncAgain) { syncAgain = false; syncSoon(); }
}
async function syncOnce() {
  loadSync(); // another window may have synced since
  if (!sync.token) return true;
  const base = `/repos/${sync.path}/git`;
  let head;
  try { head = (await gh(`${base}/ref/heads/${sync.branch}`)).object.sha; }
  catch (e) {
    if (e.status !== 409) throw e; // 409: brand new and empty, so give it a first file
    await gh(`/repos/${sync.path}/contents/README.md`, { method: 'PUT', body: { message: 'Start', content: btoa('Pages from Typewriter. The app reads and writes these files.\n') } });
    return false;
  }
  let tree;
  if (head !== sync.head) {
    tree = (await gh(`${base}/commits/${head}`)).tree.sha;
    const files = (await gh(`${base}/trees/${tree}`)).tree.filter(f => f.type === 'blob' && /^[\w-]+\.json$/.test(f.path));
    const fresh = files.filter(f => sync.seen[f.path.slice(0, -5)]?.sha !== f.sha), got = [];
    for (let i = 0; i < fresh.length; i += 6)
      got.push(...await Promise.all(fresh.slice(i, i + 6).map(async f => [f.sha, readRemote(await gh(`${base}/blobs/${f.sha}`, { raw: true }), f.path.slice(0, -5))])));
    // No waiting from here to the end of the merge, so nothing typed can slip in between.
    if (!Object.keys(sync.seen).length) adopt(got.map(g => g[1]).filter(Boolean));
    // Deleting always leaves a marker, so a file that simply vanished gets sent again.
    const there = new Set(files.map(f => f.path.slice(0, -5)));
    for (const id of Object.keys(sync.seen)) if (!there.has(id)) delete sync.seen[id];
    for (const [sha, x] of got) if (x) merge(x, sha);
    sync.head = head; sync.pending = {};
    saveSync(); refresh();
  }
  const out = toPush(), gone = Object.entries(sync.gone).filter(([id]) => !docs.has(id) && !projects.has(id));
  if (!out.length && !gone.length) return true;
  const entry = (id, content) => ({ path: id + '.json', mode: '100644', type: 'blob', content });
  const marks = out.map(x => [x.id, mark(x, '')]);
  const entries = [...out.map(x => entry(x.id, writeRemote(x))), ...gone.map(([id, t]) => entry(id, JSON.stringify({ id, gone: true, updated: t })))];
  tree ||= (await gh(`${base}/commits/${head}`)).tree.sha;
  const made = await gh(`${base}/trees`, { method: 'POST', body: { base_tree: tree, tree: entries } });
  const shas = new Map(made.tree.map(f => [f.path.slice(0, -5), f.sha]));
  const commit = await gh(`${base}/commits`, { method: 'POST', body: { message: 'Sync', tree: made.sha, parents: [head] } });
  // If we're cut off right after this lands, pending lets us recognize our own work next time.
  const agreed = Object.fromEntries([...marks.map(([id, m]) => [id, { ...m, sha: shas.get(id) }]), ...gone.map(([id, t]) => [id, { sha: shas.get(id), updated: t, gone: true }])]);
  sync.pending = agreed; saveSync();
  try { await gh(`${base}/refs/heads/${sync.branch}`, { method: 'PATCH', body: { sha: commit.sha, force: false } }); }
  catch (e) { if (e.status === 422 || e.status === 409) return false; throw e; } // the other device got there first
  Object.assign(sync.seen, agreed);
  for (const [id] of gone) delete sync.gone[id];
  sync.head = commit.sha; sync.pending = {}; saveSync();
  return true;
}
function merge(x, sha) {
  const { id } = x;
  if (sync.pending[id]?.sha === sha) { sync.seen[id] = sync.pending[id]; if (sync.pending[id].gone) delete sync.gone[id]; return; }
  const local = docs.get(id) || projects.get(id), was = sync.seen[id];
  if (x.gone) {
    if (local && was && hash(textOf(local)) !== was.b) sync.seen[id] = { sha, updated: 0, b: '' }; // written in since, so it stays
    else {
      if (local) { docs.delete(id); projects.delete(id); dirty.delete(id); erase(id); }
      delete sync.gone[id]; sync.seen[id] = { sha, updated: x.updated, gone: true };
    }
    return;
  }
  const [map, store] = mapFor(x);
  const { type, ...rec } = x;
  if (!local) {
    if (sync.gone[id] && was && hash(textOf(rec)) === was.b) return; // emptied from the trash here; about to say so
    delete sync.gone[id];
    map.set(id, rec); save(store, rec); sync.seen[id] = mark(rec, sha);
    return;
  }
  const theirs = hash(textOf(rec)), ours = hash(textOf(local));
  const theyWrote = theirs !== was?.b, weWrote = ours !== was?.b, theyNewer = rec.updated > local.updated;
  const result = { ...(theyNewer ? rec : local) };
  if ('body' in rec && theirs !== ours) {
    if (theyWrote && weWrote && local.body.trim()) {
      result.body = local.body;
      const copy = { ...rec, id: uid(), title: titleOf(rec) + ' (from other device)', order: rec.order + .5 };
      if (rec.body.trim()) { docs.set(copy.id, copy); saveDoc(copy); }
    } else result.body = theyWrote ? rec.body : local.body;
  }
  sync.seen[id] = mark(rec, sha);
  const same = JSON.stringify(Object.entries(result).sort()) === JSON.stringify(Object.entries(rec).sort());
  if (!same) result.updated = Math.max(rec.updated, local.updated) + 1;
  if (ui.carets[id] && 'body' in result) ui.carets[id] = ui.carets[id].map(at => follow(local.body, result.body, at));
  // Keep the same object: the page being typed on holds on to it.
  for (const k of Object.keys(local)) if (!(k in result)) delete local[k];
  Object.assign(local, result);
  save(store, local);
}
const erase = id => tx('readwrite', t => { t.objectStore('docs').delete(id); t.objectStore('projects').delete(id); }).catch(() => {});
// Joining for the first time: fold this device's "Novel" into the "Novel" already there.
function adopt(remote) {
  const theirs = remote.filter(x => x.type === 'project' && !x.trashed && !x.gone);
  for (const p of liveProjects()) {
    if (remote.some(x => x.id === p.id)) continue;
    const twin = theirs.find(x => x.name.trim().toLowerCase() === p.name.trim().toLowerCase());
    if (!twin) continue;
    for (const d of docs.values()) if (d.project === p.id) { d.project = twin.id; saveDoc(d); }
    projects.delete(p.id); dirty.delete(p.id); erase(p.id);
    ui.expanded = ui.expanded.map(id => id === p.id ? twin.id : id);
  }
}
function syncStatus() {
  if (problem === 'key') return 'Sync has stopped. Open Settings, then Sync.';
  if (problem === 'access') return 'Sync can’t reach your repository. Open Settings, then Sync.';
  if (!navigator.onLine || problem === 'offline') return 'Offline. Will sync when you’re back.';
  if (problem || toPush().length || !sync.at) return 'Waiting to sync';
  const at = new Date(sync.at), today = at.toDateString() === new Date().toDateString();
  return 'Synced ' + (today ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleDateString(undefined, { month: 'long', day: 'numeric' }));
}
function syncSettings() {
  if (!sync.token) return syncSetup();
  const why = problem === 'key' ? 'GitHub no longer accepts this key. Turn sync off, then on again with a new one. Your writing is still here.'
    : problem === 'access' ? `GitHub won’t let this key open ${sync.path}. Check that the repository still exists and that the key can read and write its contents.`
    : `${syncStatus()}. Your pages are kept in ${sync.path}, a private repository on GitHub.`;
  openDialog('Sync', el('p', { textContent: why }), el('div', { className: 'menu' },
    btn('Sync now', async () => { dlg.close(); await syncNow(); notice(syncStatus()); }),
    btn('Copy key for another device', async () => { try { await navigator.clipboard.writeText(sync.token); notice('Copied. Treat it like a password.'); } catch { notice('Copying didn’t work here.'); } dlg.close(); }),
    btn('Turn off sync', () => { sync = null; localStorage.removeItem(SYNC); loadSync(); problem = ''; dlg.close(); render(); notice('Sync is off. Your writing is still on this device.'); })),
    el('div', { className: 'end' }, btn('Done', () => dlg.close())));
}
function syncSetup() {
  const link = (text, href) => el('a', { textContent: text, href, target: '_blank', rel: 'noopener' });
  const input = el('input', { type: 'password', ariaLabel: 'Key', placeholder: 'Paste your key', autocomplete: 'off', autocapitalize: 'off', spellcheck: false });
  const said = el('p', { role: 'status' }), go = el('button', { textContent: 'Turn on' });
  const form = el('form', {}, input, said, el('div', { className: 'end' }, btn('Cancel', () => dlg.close()), go));
  form.onsubmit = async e => {
    e.preventDefault();
    const token = input.value.trim();
    if (!token) return input.focus();
    go.disabled = true; said.textContent = 'Checking…';
    try { await connect(token); dlg.close(); render(); notice(problem ? syncStatus() : 'Sync is on.'); }
    catch (err) { said.textContent = err.say || 'Couldn’t reach GitHub. Check your connection and try again.'; go.disabled = false; }
  };
  openDialog('Sync your devices',
    el('p', { textContent: 'Your pages are kept in a private GitHub repository only you can open. Already set up on another device? Copy the key there and paste it below.' }),
    el('p', {}, '1. ', link('Make the private repository', `https://github.com/new?name=${REPO}&visibility=private&description=Pages+from+Typewriter`), '. Everything is filled in, so just create it.'),
    el('p', {}, '2. ', link('Make a key', 'https://github.com/settings/personal-access-tokens/new?name=Typewriter&description=Syncs+my+writing&expires_in=none&contents=write'), `. Under Repository access, choose Only select repositories, then ${REPO}. Generate it and copy it.`),
    el('p', { textContent: '3. Paste the key here.' }), form);
}
async function connect(token) {
  const say = text => Object.assign(new Error(), { say: text });
  let me, repo;
  try { me = await gh('/user', { token }); }
  catch (e) { throw e.status === 401 ? say('GitHub didn’t recognize that key. Copy the whole thing and try again.') : e; }
  try { repo = await gh(`/repos/${me.login}/${REPO}`, { token }); }
  catch (e) { throw e.status === 404 || e.status === 403 ? say(`That key can’t see ${me.login}/${REPO}. Check that the repository exists and that you chose it when making the key.`) : e; }
  if (!repo.private) throw say('That repository is public, so anyone could read your pages. Make it private first.');
  localStorage.removeItem(SYNC); loadSync();
  Object.assign(sync, { token, path: repo.full_name, branch: repo.default_branch });
  saveSync();
  await syncNow();
}
addEventListener('online', () => syncNow());

/* ---------- Settings ---------- */
function settings() {
  const set = (label, value, f) => el('div', { className: 'set' }, el('span', { textContent: label }), btn(value, () => { f(); applyUi(); saveUi(); holdLine(); settings(); }, { ariaLabel: `${label}: ${value}` }));
  const sizes = [[17, 'Small'], [19, 'Medium'], [22, 'Large'], [26, 'Extra large']], si = Math.max(0, sizes.findIndex(s => s[0] === ui.size));
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  openDialog('Settings',
    set('Dark mode', { auto: 'Match device', on: 'On', off: 'Off' }[ui.dark], () => { ui.dark = { auto: 'on', on: 'off', off: 'auto' }[ui.dark]; }),
    set('Letters', sizes[si][1], () => { ui.size = sizes[(si + 1) % sizes.length][0]; }),
    set('Key sounds', ui.sound ? 'On' : 'Off', () => { ui.sound = !ui.sound; }),
    set('Spelling marks', ui.spelling ? 'On' : 'Off', () => { ui.spelling = !ui.spelling; }),
    el('div', { className: 'set' }, el('span', { textContent: 'Sync' }), btn(sync.token ? 'On' : 'Off', syncSettings, { ariaLabel: `Sync: ${sync.token ? 'On' : 'Off'}` })),
    el('div', { className: 'menu' }, btn('Recently deleted', trash), btn('Bring in a backup or text file', () => $('file').click()),
      installed ? null : btn('Put this on your iPad', installHelp)),
    el('p', { textContent: 'With a keyboard: Esc shows or hides everything, ⌘ Enter starts a new page, ⌘ J moves to the next tab. Put *stars* around words to make them italic when you export.' }),
    el('div', { className: 'end' }, btn('Done', () => dlg.close())));
}
const installHelp = () => openDialog('Put this on your iPad',
  el('p', { textContent: '1. Open this page in Safari on the iPad.' }), el('p', { textContent: '2. Tap the Share button, the square with an arrow pointing up.' }),
  el('p', { textContent: '3. Choose Add to Home Screen, then Add.' }),
  el('p', { textContent: 'The Home Screen app keeps its own writing, separate from Safari. If you’ve already started here, tap Export and choose the backup first, then bring that file into the app from Settings. The same steps work on an iPhone, and Sync in Settings keeps the two together.' }),
  el('div', { className: 'end' }, btn('Done', () => dlg.close())));

/* ---------- Buttons and keys ---------- */
$('mark').onclick = () => drawer(!isOpen());
$('scrim').onclick = () => drawer(false);
$('search').oninput = renderList;
$('new-project').onclick = () => ask('Name your project', '', 'Add', name => {
  const p = addProject(name); ui.expanded.push(p.id); render();
  $('list').lastElementChild.scrollIntoView({ block: 'nearest' });
});
$('settings').onclick = settings;
$('export').onclick = exportMenu;
addEventListener('keydown', e => {
  if (dlg.open || e.isComposing) return;
  const cmd = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
  if (e.key === 'Escape') { e.preventDefault(); drawer(!isOpen()); }
  else if (cmd && e.key === 'Enter') { e.preventDefault(); create('page', docs.get(ui.active).project); }
  else if (cmd && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    go(ui.tabs[(ui.tabs.indexOf(ui.active) + 1) % ui.tabs.length]);
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) { rememberCaret(); saveUi(); stash(); pump(); } syncNow(); });
addEventListener('pagehide', () => { rememberCaret(); saveUi(); stash(); });

/* ---------- Begin ---------- */
(async () => {
  applyUi(); fit();
  try { fill(...await loadAll()); unstash(); }
  catch { page.readOnly = true; return notice('This browser won’t let Typewriter save, so writing is turned off. If you’re in a private window, try a regular one.', true); }
  if (!projects.size) {
    const first = addProject('Poetry'); addProject('Short stories'); addProject('Novel');
    show(addDoc('page', first.id).id);
  } else if (live(docs.get(ui.active))) show(ui.active, ui.carets[ui.active]);
  else fallback();
  refit();
  page.focus({ preventScroll: true });
  document.fonts?.ready.then(holdLine);
  syncNow();
  setInterval(() => { if (!document.hidden) syncNow(); }, 60000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
})();
