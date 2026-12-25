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
const saveDoc = d => { d.updated = Date.now(); save('docs', d); };
const saveProject = p => { p.updated = Date.now(); save('projects', p); };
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
  if (!live(docs.get(ui.active))) return fallback();
  const d = docs.get(ui.active);
  if (page.value !== d.body) { const s = page.selectionStart, top = page.scrollTop; page.value = d.body; page.setSelectionRange(s, s); page.scrollTop = top; }
  if (isOpen()) render();
};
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
  $('backed').textContent = ui.backedUp ? 'Last backup: ' + new Date(ui.backedUp).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : 'Not backed up yet';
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
  for (const id of [...ps, ...ds]) { projects.delete(id); docs.delete(id); dirty.delete(id); delete ui.carets[id]; }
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
    for (const p of data.projects) if (okStr(p?.id) && okStr(p.name) && !(projects.get(p.id)?.updated >= p.updated)) { p.order = +p.order || 1; projects.set(p.id, p); save('projects', p); }
    for (const d of data.docs) if (okStr(d?.id) && okStr(d.body) && okStr(d.title) && KINDS.some(k => k[0] === d.kind) && projects.has(d.project) && !(docs.get(d.id)?.updated >= d.updated)) { d.order = +d.order || 1; docs.set(d.id, d); save('docs', d); pagesIn++; }
    last = true;
  }
  e.target.value = '';
  dlg.close();
  if (live(docs.get(ui.active))) page.value = docs.get(ui.active).body;
  fallback(); render();
  notice(bad ? 'That file isn’t a Typewriter backup or a plain text file.' : pagesIn ? `Brought in ${plural(pagesIn, 'page')}.` : last ? 'You already have everything in that backup.' : '');
};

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
    el('div', { className: 'menu' }, btn('Recently deleted', trash), btn('Bring in a backup or text file', () => $('file').click()),
      installed ? null : btn('Put this on your iPad', installHelp)),
    el('p', { textContent: 'With a keyboard: Esc shows or hides everything, ⌘ Enter starts a new page, ⌘ J moves to the next tab. Put *stars* around words to make them italic when you export.' }),
    el('div', { className: 'end' }, btn('Done', () => dlg.close())));
}
const installHelp = () => openDialog('Put this on your iPad',
  el('p', { textContent: '1. Open this page in Safari on the iPad.' }), el('p', { textContent: '2. Tap the Share button, the square with an arrow pointing up.' }),
  el('p', { textContent: '3. Choose Add to Home Screen, then Add.' }),
  el('p', { textContent: 'The Home Screen app keeps its own writing, separate from Safari and from your other devices. If you’ve already started here, tap Export and choose the backup first, then bring that file into the app from Settings.' }),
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
document.addEventListener('visibilitychange', () => { if (document.hidden) { rememberCaret(); saveUi(); stash(); pump(); } });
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
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
})();
