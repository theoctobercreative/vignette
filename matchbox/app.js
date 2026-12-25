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
  v: 1, matches: [], candles: [],
  drawers: ['Writing', 'Drawing', 'The shop', 'Thryft', 'Home', 'Odd finds'],
  shop: { cap: 90, day: dayKey(), used: 0, borrowed: 0, running: null },
  backedUp: null,
});
let state = fresh();
try { const raw = localStorage.getItem(KEY); if (raw) state = Object.assign(fresh(), JSON.parse(raw)); } catch { /* start fresh */ }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch { notice('This iPad is out of room. Save a copy from Keeping.'); }
}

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
async function getPhoto(id) {
  if (!photoCache.has(id)) photoCache.set(id, await photos('readonly', s => s.get(id)).catch(() => null));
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

/* ---------- Doodles ---------- */
const svg = (box, w, inner) => {
  const t = el('template', { innerHTML: `<svg class="doodle" viewBox="${box}" width="${w}" aria-hidden="true"><g filter="url(#wob)">${inner}</g></svg>` });
  return t.content.firstChild;
};
const HOLDER = '<path d="M45 68c8-2 24-1 31 0l1 60c-10 2-24 2-33 0z"/><path d="M53 69c0 9 4 11 3 18"/>'
  + '<path d="M29 130c16-4 47-4 63 0-2 12-18 16-32 16s-29-4-31-16z"/><path d="M92 132c12-4 14 10 0 8"/>';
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
function notice(text) {
  const n = $('notice');
  n.textContent = text; n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { n.hidden = true; }, 3600);
}

/* ---------- Dialogs ---------- */
const dialog = $('dialog');
function show(...kids) { dialog.replaceChildren(...kids.flat().filter(Boolean)); if (!dialog.open) dialog.showModal(); }
function hide() { if (dialog.open) dialog.close(); }
dialog.addEventListener('click', e => { if (e.target === dialog) hide(); });
dialog.addEventListener('close', () => { dialog.replaceChildren(); render(); });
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
$('strike').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('spark').value.trim();
  if (!text) return;
  $('spark').value = '';
  strike(text);
});

async function light(m) {
  const cur = lit();
  if (cur && !await ask('One candle at a time', `"${cur.title}" is burning. Set it on the mantel and light this one instead?`, 'Light this one', 'Keep it burning')) return;
  if (cur) { cur.status = 'mantel'; cur.set = Date.now(); }
  const first = m.text.split('\n')[0];
  const c = { id: uid(), title: first.length > 70 ? first.slice(0, 67) + '...' : first, why: '', notes: m.text.length > first.length || first.length > 70 ? m.text : '',
    steps: [], status: 'lit', mine: m.mine, drawer: m.drawer, lit: Date.now(), set: null, sat: [] };
  state.candles.unshift(c);
  m.status = 'kindling'; m.candle = c.id; m.touched = Date.now();
  save(); hide(); tab = 'candle'; render();
  notice('Lit. Everything else can wait in the box.');
}
function relight(c) {
  const cur = lit();
  const go = () => { if (cur) { cur.status = 'mantel'; cur.set = Date.now(); } c.status = 'lit'; c.lit = Date.now(); save(); tab = 'candle'; render(); };
  if (!cur) return go();
  ask('One candle at a time', `"${cur.title}" is burning. Set it on the mantel and relight this one?`, 'Relight', 'Keep it burning').then(y => y && go());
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

/* ---------- Rooms ---------- */
let tab = 'candle', drawer = null;
const TABS = [['candle', 'The candle'], ['box', 'Matchbox'], ['mantel', 'Mantel'], ['shop', 'Shop hours']];
const SUBS = { candle: 'one candle at a time', box: 'every spark, safely kept', mantel: 'resting, finished, and let go', shop: 'the shop keeps hours, and so do you' };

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
        : 'Catch a spark above. When one of them will not leave you alone, light it.' }),
      warm.length ? el('ul', { className: 'list', style: 'text-align:left;margin-top:14px' }, warm.map(m => el('li', null,
        el('button', { type: 'button', className: 'grow', textContent: m.text, onclick: () => openMatch(m) }),
        btn('Light it', () => light(m), 'link')))) : null));
    return out;
  }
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
  return out;
}

function boxRoom() {
  const all = inBox(), out = [];
  if (!all.length) return [el('section', { className: 'card center' }, DOODLE.box(), el('h2', { textContent: 'The box is empty' }),
    el('p', { className: 'muted', textContent: 'Every idea goes here first. Catching one costs nothing and promises nothing.' }))];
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
  for (const m of state.matches) if (m.photo) pics[m.photo] = await getPhoto(m.photo);
  state.backedUp = Date.now(); save();
  const name = 'matchbox-' + dayKey() + '.json';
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
    catch { return notice('That is not a Matchbox copy.'); }
    if (!await ask('Bring this copy back?', `It holds ${plural(data.state.matches.length, 'match', 'matches')} and ${plural(data.state.candles.length, 'candle')}, and replaces everything on this iPad.`, 'Replace')) return;
    for (const [id, src] of Object.entries(data.photos || {})) if (src) await putPhoto(id, src);
    state = Object.assign(fresh(), data.state); save(); render(); notice('Everything is back.');
  };
  input.click();
}
function keeping() {
  const drawers = el('input', { className: 'field', value: state.drawers.join(', '), ariaLabel: 'Drawers',
    onchange: () => { const d = [...new Set(drawers.value.split(',').map(s => s.trim()).filter(Boolean))]; if (d.length) { state.drawers = d; save(); } } });
  show(el('h2', { textContent: 'Keeping' }),
    el('p', { className: 'caps', textContent: 'Your drawers, separated by commas' }), drawers,
    el('p', { className: 'caps', style: 'margin-top:24px', textContent: 'A copy for safekeeping' }),
    el('p', { className: 'small muted', style: 'text-align:center', textContent: 'Everything lives only on this iPad. Save a copy to Files now and then. '
      + (state.backedUp ? 'Last copy saved ' + ago(state.backedUp) + '.' : 'No copy saved yet.') }),
    el('div', { className: 'row' }, btn('Save a copy', exportAll, 'btn quiet'), btn('Bring back a copy', importAll, 'btn quiet'), btn('Done', hide)));
}
$('keeping').onclick = keeping;

/* ---------- Render ---------- */
function render() {
  if (dialog.open) return;
  const now = shopNow();
  $('eyebrow').textContent = new Date(Date.now() - 4 * 36e5).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  $('sub').textContent = SUBS[tab];
  $('tabs').replaceChildren(...TABS.map(([id, label]) => el('button', { type: 'button', ariaCurrent: tab === id ? 'page' : null,
    textContent: id === 'shop' && now.open ? 'Open · ' + clock(now.left) : label, onclick: () => { tab = id; render(); scrollTo(0, 0); } })));
  $('view').replaceChildren(...({ candle: candleRoom, box: boxRoom, mantel: mantelRoom, shop: shopRoom })[tab]().filter(Boolean));
}
setInterval(() => {
  const was = state.shop.running, now = shopNow();
  if (was && !state.shop.running) return render();
  if (!now.open) return;
  const c = $('clock'); if (c) c.textContent = clock(now.left);
  const t = $('tabs').lastChild; if (t) t.textContent = 'Open · ' + clock(now.left);
}, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

render();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
