import settings from './config.js';

const $ = id => document.getElementById(id);
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי'];
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const SLOTS = [['8:00', '8:50'], ['8:50', '9:40'], ['10:10', '10:55'], ['10:55', '11:40'], ['12:00', '12:45'], ['12:45', '13:30']];
const AFTER_BREAK = [2, 4];
const CART = 'cart';
const COLORS = ['#ffa88c', '#95dba9', '#98caff', '#f9b0d2', '#cfe065', '#fbbd6a', '#86dfd9', '#d6bdf5', '#e6cfa3', '#b9c9d8'];

// Builds elements. Text always goes in as text, so names and notes can never run as code.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && !k.startsWith('aria')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter(c => c != null && c !== false));
  return el;
}

/* ---------- time ---------- */
// Dates are plain YYYY-MM-DD, handled in UTC so time zones cannot shift the day.
const toDate = s => new Date(s + 'T00:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const today = () => { const d = new Date(); return iso(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))); };
const weekday = s => toDate(s).getUTCDay();
const sunday = s => addDays(s, -weekday(s));
const minutes = t => { const [a, b] = t.split(':'); return a * 60 + +b; };
const clock = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const short = s => { const d = toDate(s); return `${d.getUTCDate()}.${d.getUTCMonth() + 1}`; };
const idOf = (date, slot) => `${date}_${slot}`;
const isPast = (date, slot) => date < today() || (date === today() && clock() >= minutes(SLOTS[slot][1]));
const dayText = date => date === today() ? 'היום' : date === addDays(today(), 1) ? 'מחר' : `יום ${DAYS[weekday(date)]} ${short(date)}`;
function firstWeek() {
  const d = weekday(today());
  return d === 6 || (d === 5 && clock() > minutes('13:30')) ? addDays(sunday(today()), 7) : sunday(today());
}
function weekTitle(start) {
  const a = toDate(start), b = toDate(addDays(start, 5)), same = a.getUTCMonth() === b.getUTCMonth();
  return `${a.getUTCDate()}${same ? '' : ' ב' + MONTHS[a.getUTCMonth()]} עד ${b.getUTCDate()} ב${MONTHS[b.getUTCMonth()]}`;
}
// Each name keeps its own colour, and two names on screen share one only when colours run out.
let colors = {};
const favourite = name => [...name].reduce((n, c) => Math.imul(n ^ c.codePointAt(), 16777619) >>> 0, 2166136261) % COLORS.length;
const color = name => COLORS[colors[name] ?? favourite(name)];
function mixColors() {
  const names = [...new Set([user.name, ...Object.values(week).flat().map(b => b.name), ...Object.values(upcoming).flat().map(b => b.name),
    ...computers.filter(c => stateOf(c) === 'away').map(c => c.location)])];
  for (const name of names) {
    if (name in colors) continue;
    const used = new Set(Object.values(colors));
    let i = favourite(name);
    for (let n = 0; n < COLORS.length && used.has(i); n++) i = (i + 1) % COLORS.length;
    colors[name] = i;
  }
}

/* ---------- state and data ---------- */
const FB = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-';
let fb, auth, db, user = null;
let computers = [], computersReady = false, week = {}, upcoming = {};  // lesson id -> bookings
let weekStart, shownDay, slide = '', seen = null, weekReady = false, stops = [], stopWeek;
let picked = new Set(), amount = Infinity, sliding = false, note = '', trayError = '', saving = false;

async function connect() {
  const [app, a, f] = await Promise.all([import(FB + 'app.js'), import(FB + 'auth.js'), import(FB + 'firestore.js')]);
  // Firebase Hosting supplies the project's settings, so they are not kept in the code.
  const { emulator, ...options } = settings.emulator ? settings : await fetch('/__/firebase/init.json').then(r => r.json());
  fb = { ...a, ...f };
  const instance = app.initializeApp(options);
  auth = a.getAuth(instance); db = f.getFirestore(instance);
  if (emulator) {  // only set by the automated tests
    a.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    f.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
}
function explain(err) {
  if (!err.code) return err.message;
  if (err.code === 'permission-denied') return 'זה לא נשמר. אולי מישהו הקדים אותך, כדאי להסתכל שוב בלוח';
  if (/unavailable|network/.test(err.code)) return 'אין חיבור לאינטרנט כרגע';
  return `משהו השתבש (${err.code}). שווה לנסות שוב`;
}
const lessons = snapshot => Object.fromEntries(snapshot.docs.map(d => [d.id, Object.entries(d.data().bookings)
  .map(([key, b]) => ({ ...b, key, date: d.id.slice(0, 10), slot: +d.id.slice(-1), lesson: d.id, mine: b.uid === user.uid }))]));

// Everything is live: a booking by anyone appears on every open screen by itself.
function listen() {
  const lost = err => { if (user) toast(explain(err)); };
  stops = [
    fb.onSnapshot(fb.collection(db, 'computers'), s => {
      computers = s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => a.number.localeCompare(b.number, 'he', { numeric: true }));
      if (s.empty && user.admin && !s.metadata.fromCache) return fillFirstTime();
      computersReady = true; draw();
    }, lost),
    fb.onSnapshot(fb.query(fb.collection(db, 'lessons'), fb.where('date', '>=', today())), s => { upcoming = lessons(s); draw(); }, lost),
  ];
  showWeek(firstWeek());
}
function showWeek(start, direction = '') {
  stopWeek?.();
  weekStart = start; slide = direction; week = {}; seen = null; weekReady = false;
  const days = DAYS.map((_, i) => addDays(start, i));
  if (!days.includes(shownDay)) shownDay = days.includes(today()) ? today() : days[0];
  draw();
  stopWeek = fb.onSnapshot(fb.query(fb.collection(db, 'lessons'), fb.where('date', '>=', days[0]), fb.where('date', '<=', days[5])),
    s => { week = lessons(s); weekReady = true; draw(); }, err => { if (user) toast(explain(err)); });
}
const at = id => week[id] || upcoming[id] || [];
const hasCart = list => list.find(b => b.ids[0] === CART);
const usable = () => computers.filter(c => c.inCart && c.status === 'active');
const count = n => n === 1 ? 'מחשב אחד' : `${n} מחשבים`;
const whatText = b => b.ids[0] === CART ? 'כל העגלה' : count(b.ids.length);

// Reads and writes the lesson in one step, so a clash with someone else is always caught.
function change(lesson, key, booking) {
  const ref = fb.doc(db, 'lessons', lesson);
  return fb.runTransaction(db, async tx => {
    const { bookings, taken } = (await tx.get(ref)).data() || { bookings: {}, taken: [] };
    let now = taken;
    if (booking) {
      const clash = Object.values(bookings).find(b => booking.ids[0] === CART || b.ids[0] === CART || b.ids.some(i => booking.ids.includes(i)));
      if (clash) throw new Error(`${clash.name} כבר שם`);
      bookings[key] = booking; now = [...taken, ...booking.ids];
    } else if (bookings[key]) {
      now = taken.filter(i => !bookings[key].ids.includes(i)); delete bookings[key];
    } else return;
    tx.set(ref, { date: lesson.slice(0, 10), bookings, taken: now, change: key });
  });
}
const newKey = () => fb.doc(fb.collection(db, 'lessons')).id;

/* ---------- the question at the top ---------- */
// Who has the cart this minute: null outside lessons.
function nowState() {
  const t = clock(), day = today(), list = slot => upcoming[idOf(day, slot)] || [];
  const on = SLOTS.findIndex(([a, b]) => t >= minutes(a) && t < minutes(b));
  if (on < 0 || weekday(day) === 6) return null;
  const holder = hasCart(list(on)), used = list(on).reduce((n, b) => n + b.ids.length, 0);
  if (!holder) return { used };
  const end = SLOTS.findIndex((_, i) => i >= on && hasCart(list(i + 1))?.uid !== holder.uid);
  return { holder, until: SLOTS[end][1] };
}
let arrived = false;
function buggy(now) {
  const inside = computers.filter(c => c.inCart), arrive = !arrived && computersReady;
  if (computersReady) arrived = true;
  const sign = now?.holder ? [now.holder.name, h('small', {}, `עד ${now.until}`)] : now ? [now.used ? 'יש עוד מקום' : 'פנויה!'] : null;
  return h('button', { className: 'buggy' + (arrive ? ' arrive' : ''), 'aria-label': 'איפה המחשבים כרגע?', 'data-focus': 'buggy',
    onclick: () => document.querySelector('.where').scrollIntoView({ behavior: 'smooth' }) },
  sign && h('span', { className: 'sign hand', style: `--c:${now.holder ? color(now.holder.name) : '#fff'}` }, sign),
  h('span', { className: 'frame' }, (inside.length ? inside : Array(15).fill(null)).map(c => h('i', { className: c && stateOf(c) !== 'home' || now?.holder ? 'out' : '' }))),
  h('span', { className: 'wheels' }, h('i'), h('i')));
}
// The nearest completely free lessons, at most two from each day.
function nearest() {
  const found = [];
  for (let n = 0; n < 21 && found.length < 4; n++) {
    const date = addDays(today(), n);
    if (weekday(date) === 6) continue;
    found.push(...SLOTS.map((_, slot) => ({ date, slot, id: idOf(date, slot) })).filter(l => !isPast(date, l.slot) && !upcoming[l.id]?.length).slice(0, 2));
  }
  return found.slice(0, 4);
}
function nowPart() {
  const now = nowState(), day = today(), t = clock();
  const when = l => l.date === day && t >= minutes(SLOTS[l.slot][0]) ? 'ממש עכשיו' : dayText(l.date);
  return h('div', { className: 'scene' }, h('div', { className: 'ask' }, h('h1', {}, `${user.name.split(' ')[0]}, מתי צריך את העגלה?`), h('p', {}, 'אלה השיעורים הפנויים הכי קרובים:'),
    h('div', { className: 'tickets' }, nearest().map(l => h('button', { className: 'ticket', 'aria-pressed': String(picked.has(l.id)), 'data-focus': 't' + l.id, onclick: () => {
      shownDay = l.date;
      if (sunday(l.date) !== weekStart) showWeek(sunday(l.date), 'fromnext');
      pick(l.id);
    } }, h('span', {}, when(l)), h('b', {}, `שיעור ${l.slot + 1}`), h('span', {}, h('bdi', { dir: 'ltr' }, SLOTS[l.slot].join('-'))))))), buggy(now));
}
function mineLine() {
  const mine = Object.values(upcoming).flat().filter(b => b.mine && !isPast(b.date, b.slot)).sort((a, b) => a.lesson < b.lesson ? -1 : 1);
  if (!mine.length) return null;
  return h('div', { className: 'mine-line' }, h('span', {}, 'כבר שלך:'), mine.slice(0, 5).map(b =>
    h('button', { className: 'chip', onclick: () => { shownDay = b.date; if (sunday(b.date) !== weekStart) showWeek(sunday(b.date)); bookingDialog(b); } },
      `${dayText(b.date)}, שיעור ${b.slot + 1}`)), mine.length > 5 && h('span', {}, `ועוד ${mine.length - 5}`));
}

/* ---------- week ---------- */
function weekPart() {
  const days = DAYS.map((_, i) => addDays(weekStart, i)), day = today(), t = clock();
  const relative = { [sunday(day)]: 'השבוע', [addDays(sunday(day), 7)]: 'שבוע הבא', [addDays(sunday(day), -7)]: 'שבוע שעבר' }[weekStart];
  const fresh = new Set(Object.values(week).flat().map(b => b.key)), first = !seen;
  const cls = d => d === shownDay ? ' shown' : '';
  const total = usable().length;

  const cell = (date, slot) => {
    const id = idOf(date, slot), list = week[id] || [], past = isPast(date, slot), cart = hasCart(list);
    const used = list.reduce((n, b) => n + b.ids.length, 0), left = total - used;
    return h('div', { className: 'cell' + cls(date) + (past ? ' past' : '') + (AFTER_BREAK.includes(slot) ? ' break' : ''), 'data-day': date },
      list.map(b => h('button', { className: 'card hand' + joins(date, slot, b) + (b.mine ? ' mine' : '') + (!first && !seen.has(b.key) ? ' new' : ''), style: `--c:${color(b.name)}`,
        'data-focus': b.key, onclick: () => bookingDialog(b) }, h('span', { className: 'who' }, b.name), b.ids[0] !== CART && h('small', {}, count(b.ids.length)), b.notes && h('small', {}, b.notes))),
      !past && !cart && (!list.length || left > 0) && h('button', { className: 'free' + (list.length ? ' some' : ''), style: `--c:${color(user.name)}`, 'aria-pressed': String(picked.has(id)), 'data-focus': id,
        'aria-label': `יום ${DAYS[weekday(date)]} ${short(date)}, שיעור ${slot + 1}, ${list.length ? `נשארו ${left}` : 'פנוי'}`,
        'data-pick': id, onclick: () => { if (dragged !== id) pick(id); dragged = ''; } }, picked.has(id) ? h('span', { className: 'hand' }, user.name) : list.length ? `נשארו ${left}` : h('span', { className: 'plus', 'data-name': user.name }, '+')));
  };
  // Lessons in a row by the same teacher read as one block.
  const same = (a, b) => a && b && a.uid === b.uid && a.ids[0] === CART && b.ids[0] === CART;
  const joins = (date, slot, b) => {
    const near = i => i >= 0 && i < SLOTS.length ? (week[idOf(date, i)] || [])[0] : null;
    return (!AFTER_BREAK.includes(slot) && same(b, near(slot - 1)) && !b.notes ? ' cont' : '')
      + (!AFTER_BREAK.includes(slot + 1) && same(b, near(slot + 1)) && !near(slot + 1).notes ? ' more' : '');
  };
  const full = d => SLOTS.filter((_, i) => (week[idOf(d, i)] || []).length).length / 6 * 100;
  const sheet = h('div', { className: 'sheet ' + slide }, h('div', { className: 'corner' }),
    days.map(d => h('div', { className: 'day' + (d === day ? ' today' : '') }, DAYS[weekday(d)], h('small', {}, short(d)))),
    SLOTS.map(([a, b], i) => [h('div', { className: 'hour' + (days.includes(day) && t >= minutes(a) && t < minutes(b) ? ' on' : '') + (AFTER_BREAK.includes(i) ? ' break' : '') },
      String(i + 1), h('small', {}, `${a}-${b}`)), days.map(d => cell(d, i))]));
  slide = ''; if (weekReady) seen = fresh;

  let x = null;  // on a phone, a sideways swipe moves between days
  sheet.addEventListener('touchstart', e => { x = [e.touches[0].clientX, e.touches[0].clientY]; }, { passive: true });
  sheet.addEventListener('touchend', e => {
    const dx = e.changedTouches[0].clientX - x[0], dy = e.changedTouches[0].clientY - x[1];
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 2 || innerWidth > 760) return;
    const step = dx > 0 ? 1 : -1, to = days.indexOf(shownDay) + step;
    if (to < 0) { shownDay = addDays(weekStart, -2); showWeek(addDays(weekStart, -7), 'fromprev'); }
    else if (to > 5) { shownDay = addDays(weekStart, 7); showWeek(addDays(weekStart, 7), 'fromnext'); }
    else { shownDay = days[to]; slide = step > 0 ? 'fromnext' : 'fromprev'; draw(); }
  });
  return h('section', {},
    h('div', { className: 'weekbar' }, h('h2', {}, relative || weekTitle(weekStart), relative && h('small', {}, weekTitle(weekStart))),
      weekStart >= sunday(day) && h('span', { className: 'hint' }, 'לוחצים או גוררים על כמה שיעורים'),
      weekStart !== firstWeek() && h('button', { className: 'today-btn', onclick: () => showWeek(firstWeek(), weekStart > firstWeek() ? 'fromprev' : 'fromnext') }, 'חזרה להיום'),
      h('button', { className: 'arrow', 'aria-label': 'שבוע קודם', 'data-focus': 'prev', onclick: () => showWeek(addDays(weekStart, -7), 'fromprev') }, '→'),
      h('button', { className: 'arrow', 'aria-label': 'שבוע הבא', 'data-focus': 'next', onclick: () => showWeek(addDays(weekStart, 7), 'fromnext') }, '←')),
    h('div', { className: 'daybar' }, days.map(d => h('button', { 'aria-pressed': String(d === shownDay), 'data-focus': 'd' + d,
      onclick: () => { slide = d > shownDay ? 'fromnext' : 'fromprev'; shownDay = d; draw(); } }, DAYS[weekday(d)], h('small', {}, short(d)), h('i', { style: `--full:${full(d)}%` })))),
    sheet);
}

/* ---------- taking the cart ---------- */
// With a mouse, pressing and dragging picks (or drops) every free lesson on the way.
let drag = null, dragged = '';
const under = e => e.target.closest?.('[data-pick]')?.dataset.pick;
document.addEventListener('pointerdown', e => {
  const id = under(e); dragged = '';
  if (!id || e.pointerType !== 'mouse' || e.button) return;
  drag = { adding: !picked.has(id) }; dragged = id; pick(id);
});
document.addEventListener('pointerover', e => {
  const id = drag && under(e);
  if (id && picked.has(id) !== drag.adding) { dragged = id; pick(id); }
});
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { drag = null; });
function pick(id) {
  picked.has(id) ? picked.delete(id) : picked.add(id);
  trayError = ''; $('toast').hidden = true;
  if (!picked.size) resetTray();
  draw();
}
function resetTray() { picked.clear(); amount = Infinity; sliding = false; note = ''; trayError = ''; }
function pickedText() {
  const byDay = {};
  for (const id of [...picked].sort()) (byDay[id.slice(0, 10)] ||= []).push(+id.slice(-1) + 1);
  return Object.entries(byDay).map(([d, s]) => `${dayText(d)}, ${s.length > 1 ? 'שיעורים' : 'שיעור'} ${s.join(', ')}`).join(' · ');
}
function drawTray() {
  // Someone may have taken a picked lesson while this was open.
  for (const id of [...picked]) if (hasCart(at(id)) || isPast(id.slice(0, 10), +id.slice(-1))) { picked.delete(id); trayError = 'שיעור שבחרת נתפס הרגע, אז הורדנו אותו'; }
  if (!picked.size) { if (trayError) toast(trayError); resetTray(); $('tray').querySelector('.tray:not(.leave)')?.remove(); return; }
  if (sliding) return;
  const open = openNumbers(), shared = isShared(), total = Math.min(amount, open.length), all = () => !shared && amount >= open.length;
  const words = () => saving ? 'רגע…' : all() ? 'לקחת את כל העגלה' : `לקחת ${count(Math.min(amount, open.length))}`;
  const label = () => all() ? 'כל העגלה' : count(Math.min(amount, open.length));
  const go = h('button', { className: 'btn go', disabled: saving || (shared && !open.length), 'data-focus': 'take', onclick: take }, words());
  const big = h('output', { className: 'big' }, label());
  const mini = h('div', { className: 'mini', 'aria-hidden': 'true' }, open.map((_, i) => h('i', { className: i < total ? 'in' : '' })));
  const slider = h('input', { type: 'range', min: 1, max: open.length, value: total, 'aria-label': 'כמה מחשבים', 'data-focus': 'amount',
    onpointerdown: () => { sliding = true; }, onpointerup: () => { sliding = false; }, onpointercancel: () => { sliding = false; },
    oninput: e => {  // updates in place so dragging stays smooth
      amount = +e.target.value === open.length ? Infinity : +e.target.value;
      big.textContent = label(); go.textContent = words(); slider.setAttribute('aria-valuetext', label());
      [...mini.children].forEach((el, i) => el.classList.toggle('in', i < e.target.value));
    } });
  const before = $('tray').querySelector('.tray:not(.leave)');
  $('tray').replaceChildren(h('div', { className: 'tray', role: 'region', 'aria-label': 'לקיחת מחשבים', style: before ? 'animation:none' : '' }, h('div', { className: 'wheels', 'aria-hidden': 'true' }, h('i'), h('i')), h('div', { className: 'tray-in' },
    h('div', { className: 'picked' }, picked.size === 1 ? 'שיעור אחד' : `${picked.size} שיעורים`, h('small', {}, pickedText())),
    open.length > 1 && h('div', { className: 'much' }, h('div', {}, big, mini), slider),
    h('input', { className: 'note', placeholder: 'לאיזו כיתה? לא חובה', 'aria-label': 'הערה', maxLength: 200, value: note, 'data-focus': 'note',
      oninput: e => { note = e.target.value; }, onkeydown: e => { if (e.key === 'Enter') take(); } }),
    go, h('button', { className: 'quiet', onclick: () => { resetTray(); draw(); } }, 'ביטול'),
    shared && h('p', { className: 'share' }, `חלק מהמחשבים כבר נלקחו. נשארו ${open.length} לכל השיעורים שבחרת.`),
    trayError && h('p', { className: 'problem', role: 'alert' }, trayError))));
}
const isShared = () => [...picked].some(id => at(id).length);
function openNumbers() {
  const taken = new Set([...picked].flatMap(id => at(id).flatMap(b => b.ids)));
  return usable().map(c => c.number).filter(n => !taken.has(n));
}
async function take() {
  if (saving) return;
  sliding = false;
  const open = openNumbers(), whole = !isShared() && amount >= open.length;
  if (!whole && !open.length) return;
  saving = true; trayError = ''; draw();
  const booking = { uid: user.uid, name: user.name, notes: note.trim(), ids: whole ? [CART] : open.slice(0, amount) };
  const ids = [...picked], done = [];
  const results = await Promise.allSettled(ids.map(id => { const key = newKey(); return change(id, key, booking).then(() => done.push([id, key])); }));
  saving = false;
  const failed = ids.filter((_, i) => results[i].status === 'rejected');
  if (failed.length) {
    picked = new Set(failed);
    trayError = (done.length ? `${done.length} נשמרו, אבל לא הכול. ` : 'לא נשמר. ') + explain(results.find(r => r.status === 'rejected').reason);
  } else {
    const where = pickedText();
    leave(); resetTray();
    toast(`יש! ${where}`, 'ביטול', () => Promise.all(done.map(([id, key]) => change(id, key))));
  }
  draw();
}
// The cart that was just loaded drives off the screen.
function leave() {
  const el = $('tray').querySelector('.tray');
  if (!el) return;
  el.style.animation = ''; el.classList.add('leave'); el.inert = true;
  el.addEventListener('animationend', e => { if (e.target === el) el.remove(); });
  setTimeout(() => el.remove(), 2000);
}

/* ---------- where the computers are ---------- */
const stateOf = c => c.status === 'not-usable' ? 'broken' : c.status === 'maintenance' ? 'lost' : !c.location || c.location === 'עגלה' ? 'home' : 'away';
const placeText = c => ({ broken: 'לא תקין', lost: 'לא ברור איפה', home: 'בעגלה', away: `אצל ${c.location}` })[stateOf(c)];
function laptop(c) {
  const s = stateOf(c);
  return h('button', { className: 'pc ' + s, 'data-focus': 'c' + c.id, style: s === 'away' ? `--c:${color(c.location)}` : '', 'aria-label': `מחשב ${c.number}, ${placeText(c)}`,
    title: placeText(c) + (c.notes ? `. ${c.notes}` : ''), onclick: () => computerDialog(c) }, c.number,
  s !== 'home' && h('span', { className: 'tab' + (s === 'away' ? ' hand' : '') }, { broken: 'לא תקין', lost: '?', away: c.location }[s]), c.notes && h('span', { className: 'dot' }));
}
function cartPart() {
  const inside = computers.filter(c => c.inCart), outside = computers.filter(c => !c.inCart);
  const n = s => inside.filter(c => stateOf(c) === s).length;
  const parts = [`${n('home')} בעגלה`, n('away') && `${n('away')} אצל מורים`, n('lost') && `${n('lost')} לא ברור איפה`, n('broken') && `${n('broken')} לא תקינים`].filter(Boolean);
  if (!computers.length) return h('section', { className: 'where' });
  return h('section', { className: 'where' }, h('h2', {}, 'איפה המחשבים כרגע?'),
    h('p', {}, inside.length ? `${parts.join(', ')}. מצאת מחשב, או לקחת אחד? לוחצים עליו ומעדכנים.` : ''),
    inside.length > 0 && h('div', { className: 'rig' }, h('div', { className: 'cart' }, inside.map(laptop)), h('div', { className: 'wheels' }, h('i'), h('i'))),
    outside.length > 0 && h('div', { className: 'outside' }, outside.map(c => h('button', { 'data-focus': 'c' + c.id, onclick: () => computerDialog(c) }, h('b', {}, c.name), ' ', placeText(c)))));
}
function computerDialog(c) {
  const s = stateOf(c), save = async (status, location) => {
    try {
      await fb.updateDoc(fb.doc(db, 'computers', c.id), { status, location, notes: notes.value.trim() });
      close(); toast(`${/^\d/.test(c.number) ? 'מחשב ' : ''}${c.number}: עודכן`);
    } catch (err) { error.textContent = explain(err); }
  };
  const notes = h('input', { value: c.notes, maxLength: 200, placeholder: 'למשל: האות י׳ לא עובדת' });
  const who = h('input', { value: s === 'away' ? c.location : '', maxLength: 80, placeholder: 'שם' });
  const error = h('p', { className: 'problem', role: 'alert' });
  const place = (text, state, status, location) => h('button', { 'aria-pressed': String(state === s && (state !== 'away' || c.location === location)), onclick: () => save(status, location) }, text);
  openDialog(c.name, placeText(c),
    h('div', { className: 'places' }, place('בעגלה', 'home', 'active', 'עגלה'), place('אצלי', 'away', 'active', user.name),
      place('לא ברור איפה', 'lost', 'maintenance', 'לא ברור'), place('לא תקין', 'broken', 'not-usable', 'לא תקין')),
    h('label', { className: 'field' }, 'אצל מישהו אחר', who), h('label', { className: 'field' }, 'הערה', notes), error,
    h('div', { className: 'ends' }, h('button', { className: 'btn', onclick: () => who.value.trim() && who.value.trim() !== c.location ? save('active', who.value.trim()) : save(c.status, c.location) }, 'שמירה'),
      h('button', { className: 'quiet', onclick: close }, 'סגירה'),
      user.admin && h('button', { className: 'quiet red', onclick: async () => {
        if (!confirm(`להוציא את ${c.name} מהרשימה?`)) return;
        try { await fb.deleteDoc(fb.doc(db, 'computers', c.id)); close(); } catch (err) { error.textContent = explain(err); } } }, 'הוצאה מהרשימה')));
}

/* ---------- dialogs and messages ---------- */
const close = () => $('dialog').close();
function openDialog(title, sub, ...content) {
  $('dialog').replaceChildren(h('h2', { id: 'dt', tabIndex: -1, autofocus: true }, title), h('p', { className: 'sub' }, sub), ...content);
  $('dialog').setAttribute('aria-labelledby', 'dt');
  if (!$('dialog').open) $('dialog').showModal();
}
$('dialog').addEventListener('click', e => { if (e.target === $('dialog')) close(); });
function bookingDialog(b) {
  const canCancel = user.admin || (b.mine && b.date >= today());
  const error = h('p', { className: 'problem', role: 'alert' });
  openDialog(h('span', { className: 'hand' }, b.name), `${dayText(b.date)}, שיעור ${b.slot + 1}, ${SLOTS[b.slot].join(' עד ')}`,
    h('p', { className: 'say' }, whatText(b), b.ids[0] !== CART && `: ${b.ids.join(', ')}`, b.notes && h('br'), b.notes), error,
    h('div', { className: 'ends' }, canCancel && h('button', { className: 'btn go', onclick: async e => {
      e.target.disabled = true;
      try {
        await change(b.lesson, b.key); close();
        const { uid, name, notes, ids } = b;
        toast('השיעור התפנה', b.mine && 'החזרה', () => change(b.lesson, newKey(), { uid, name, notes, ids }));
      } catch (err) { error.textContent = explain(err); e.target.disabled = false; }
    } }, b.mine ? 'לא צריך, לפנות' : 'לפנות את השיעור'), h('button', { className: 'quiet', onclick: close }, 'סגירה')));
}
let toastTimer;
function toast(text, action, fn) {
  $('toast').replaceChildren(text, ...(action ? [h('button', { onclick: async () => {
    $('toast').hidden = true; try { await fn(); } catch (err) { toast(explain(err)); } } }, action)] : []));
  $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, action ? 8000 : 4500);
}

/* ---------- admin ---------- */
// The school's computers, as listed in the last weekly sheet. Used once, when the list is still empty.
// This file is public, so it says "a teacher" and not which one.
const LOST = [2, 4, 6, 8, 12, 19, 21, 24, 25, 30], BROKEN = [28];
const FIRST_LIST = [
  ...Array.from({ length: 30 }, (_, i) => i + 1).map(n => ({ number: String(n), name: `מחשב ${n}`, inCart: true, notes: n === 13 ? 'האות י׳ לא עובדת' : '',
    ...(LOST.includes(n) ? { status: 'maintenance', location: 'לא ברור' } : BROKEN.includes(n) ? { status: 'not-usable', location: 'לא תקין' } : { status: 'active', location: 'עגלה' }) })),
  ...[['מחשב אנגלית 2', 'מורה'], ['מחשב מדעים', 'מורה'], ['C', 'עגלה']].map(([name, location]) => ({ number: name, name, location, status: 'active', inCart: false, notes: '' })),
];
async function fillFirstTime() {
  const batch = fb.writeBatch(db);  // fixed ids, so two open tabs cannot create doubles
  FIRST_LIST.forEach((c, i) => batch.set(fb.doc(db, 'computers', `first-${i + 1}`), c));
  try { await batch.commit(); } catch (err) { toast(explain(err)); }
}
let adminOpen = false, tally = null;
function adminPart() {
  const name = h('input', { maxLength: 30, placeholder: 'למשל: 31' }), inCart = h('input', { type: 'checkbox', checked: true });
  const act = fn => async e => { try { await fn(e); } catch (err) { toast(explain(err)); } };
  return h('details', { className: 'admin', open: adminOpen, ontoggle: act(async e => {
    if (adminOpen === e.target.open) return;
    adminOpen = e.target.open;
    if (!adminOpen) return;
    const n = {};
    Object.values(lessons(await fb.getDocs(fb.collection(db, 'lessons')))).flat().forEach(b => { n[b.name] = (n[b.name] || 0) + 1; });
    tally = Object.entries(n).sort((a, b) => b[1] - a[1]); draw();
  }) }, h('summary', {}, 'ניהול'),
  h('h3', {}, 'כמה שיעורים לקח כל אחד'),
  h('div', { className: 'tally' }, tally?.length ? tally.map(([who, n]) => h('span', { style: `--c:${color(who)}` }, `${who} ${n}`)) : tally ? 'עוד אין הזמנות' : 'סופר…'),
  h('h3', {}, 'מחשב חדש'),
  h('label', { className: 'field', style: 'max-width:260px' }, 'מספר או שם', name), h('label', { style: 'display:block;margin-bottom:12px' }, inCart, ' יושב בעגלה'),
  h('button', { className: 'btn', onclick: act(async () => {
    const number = name.value.trim();
    if (!number) return name.focus();
    if (computers.some(c => c.number === number)) throw new Error(`${number} כבר ברשימה`);
    await fb.addDoc(fb.collection(db, 'computers'), { number, name: /^\d+$/.test(number) ? `מחשב ${number}` : number, location: 'עגלה', status: 'active', inCart: inCart.checked, notes: '' });
    toast(`${number} נוסף`);
  }) }, 'הוספה'));
}

/* ---------- page ---------- */
function draw() {
  if (!user) return;
  // Redrawing keeps the keyboard focus, and anything being typed, where it was.
  mixColors();
  const active = document.activeElement, focus = active?.dataset?.focus, caret = active?.selectionStart;
  const typing = active?.closest?.('.admin') && active.tagName === 'INPUT';
  if (!typing) $('main').replaceChildren(h('div', { className: 'page' },
    h('header', { className: 'hall' }, h('div', { className: 'wrap' },
      h('div', { className: 'top' }, h('b', {}, 'עגלת המחשבים'), h('span', {}, `${user.name} `, h('button', { className: 'quiet', onclick: () => fb.signOut(auth) }, 'יציאה'))), nowPart())),
    h('div', { className: 'wrap' }, mineLine(), weekPart(), cartPart(), user.admin && adminPart())));
  drawTray();
  if (focus && document.activeElement !== active) {
    const el = document.querySelector(`[data-focus="${CSS.escape(focus)}"]`);
    el?.focus({ preventScroll: true }); if (focus === 'note' && caret != null) el?.setSelectionRange(caret, caret);
  }
}
async function login(e) {
  const button = e.currentTarget, error = $('loginError');
  const provider = new fb.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  button.disabled = true; error.textContent = '';
  try { await fb.signInWithPopup(auth, provider); }
  catch (err) {
    if (/popup-blocked/.test(err.code)) error.textContent = 'הדפדפן חסם את החלון של Google. מאפשרים חלונות קופצים ומנסים שוב';
    else if (!/popup-closed|cancelled-popup/.test(err.code)) error.textContent = explain(err);
  } finally { button.disabled = false; }
}
function door() {
  $('tray').replaceChildren(); if ($('dialog').open) close();
  $('main').replaceChildren(h('div', { className: 'door' }, h('div', { className: 'words' },
    h('h1', {}, 'מי לוקח את העגלה?'), h('p', {}, 'כאן רואים אצל מי המחשבים, ולוקחים אותם לשיעור. כל הקודם זוכה.'),
    h('button', { className: 'btn go', onclick: login }, 'כניסה עם Google'), h('p', { id: 'loginError', className: 'problem', role: 'alert', style: 'margin:12px 0 0' })),
  h('div', { className: 'buggy arrive', 'aria-hidden': 'true' }, h('div', { className: 'frame' }, Array.from({ length: 15 }, (_, i) =>
    h('i', { style: `--i:${i}` }))), h('div', { className: 'wheels' }, h('i'), h('i')))));
}
const problem = text => $('main').replaceChildren(h('p', { className: 'wait' }, text));

async function start() {
  if (!settings) return problem('האתר עוד בהקמה');
  // Google sign-in is allowed on the project's own address, so GitHub Pages visitors go there.
  if (location.hostname.endsWith('.github.io')) return location.replace(`https://${settings.projectId}.web.app/`);
  try { await connect(); } catch { return problem('לא הצלחנו לטעון את האתר. כדאי לבדוק את האינטרנט ולרענן'); }
  fb.onAuthStateChanged(auth, async account => {
    stops.forEach(stop => stop()); stopWeek?.(); stops = []; stopWeek = null;
    user = null; computers = []; computersReady = false; week = {}; upcoming = {}; tally = null; adminOpen = false; resetTray();
    if (!account) return door();
    try {
      const admin = await fb.getDoc(fb.doc(db, 'admin', 'check')).then(() => true, err => { if (err.code === 'permission-denied') return false; throw err; });
      user = { uid: account.uid, name: account.displayName || account.email, admin };
      listen();
    } catch (err) { problem(explain(err)); }
  });
}
setInterval(() => { if (user && !$('dialog').open && document.activeElement?.tagName !== 'INPUT') draw(); }, 60000);  // keeps "now" true
start();
