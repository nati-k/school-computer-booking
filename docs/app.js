import settings from './config.js';

const $ = id => document.getElementById(id);
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי'];
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const SLOTS = [['8:00', '8:50'], ['8:50', '9:40'], ['10:10', '10:55'], ['10:55', '11:40'], ['12:00', '12:45'], ['12:45', '13:30']];
const AFTER_BREAK = [2, 4];
const CART = 'cart';
// The classes, until the admin saves a different list.
const ROOMS = [...'אבגדהו'].flatMap(g => Array.from({ length: g === 'א' ? 4 : 3 }, (_, i) => g + (i + 1)));
const COLORS = ['#ffa88c', '#95dba9', '#98caff', '#f9b0d2', '#cfe065', '#fbbd6a', '#86dfd9', '#d6bdf5', '#e6cfa3', '#b9c9d8'];

// Builds elements. Text always goes in as text, so names and places can never run as code.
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
let computers = [], computersReady = false, week = {}, upcoming = {}, rooms = ROOMS;  // lesson id -> bookings
let people = [], blocked = {};  // for the admin only
let weekStart, shownDay, slide = '', seen = null, weekReady = false, stops = [], stopWeek;
let picked = new Set(), editor = null;  // lessons picked but not taken yet, and the open bubble

async function connect() {
  const [app, a, f] = await Promise.all([import(FB + 'app.js'), import(FB + 'auth.js'), import(FB + 'firestore.js')]);
  // Firebase Hosting supplies the project's settings, so they are not kept in the code.
  const { emulator, ...options } = settings.emulator ? settings : await fetch('/__/firebase/init.json').then(r => r.json());
  fb = { ...a, ...f };
  const instance = app.initializeApp(options);
  auth = a.getAuth(instance); 
  // Phone browsers can hold back a streamed answer, so there each update comes as an answer of its own.
  db = f.initializeFirestore(instance, matchMedia('(pointer: coarse)').matches ? { experimentalForceLongPolling: true } : {});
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
const bookingsOf = (id, bookings) => Object.entries(bookings)
  .map(([key, b]) => ({ ...b, key, date: id.slice(0, 10), slot: +id.slice(-1), lesson: id, mine: b.uid === user.uid }));
const lessons = snapshot => Object.fromEntries(snapshot.docs.map(d => [d.id, bookingsOf(d.id, d.data().bookings)]));

// Everything is live: a booking by anyone appears on every open screen by itself.
function listen() {
  const lost = err => { if (user) toast(explain(err)); };
  stops = [
    fb.onSnapshot(fb.doc(db, 'settings', 'rooms'), s => { rooms = s.data()?.rooms || ROOMS; draw(); }, lost),
    user.admin && fb.onSnapshot(fb.collection(db, 'computers'), s => {
      computers = s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => a.number.localeCompare(b.number, 'he', { numeric: true }));
      if (s.empty && !s.metadata.fromCache) return fillFirstTime();
      computersReady = true; draw();
    }, lost),
    fb.onSnapshot(fb.query(fb.collection(db, 'lessons'), fb.where('date', '>=', today())), s => { upcoming = lessons(s); draw(); }, lost),
    user.admin && fb.onSnapshot(fb.collection(db, 'people'), s => { people = s.docs.map(d => ({ ...d.data(), uid: d.id })); draw(); }, lost),
    user.admin && fb.onSnapshot(fb.collection(db, 'blocked'), s => { blocked = Object.fromEntries(s.docs.map(d => [d.id, d.data()])); draw(); }, lost),
  ].filter(Boolean);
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
const count = n => n === 1 ? 'מחשב אחד' : `${n} מחשבים`;
const roomText = room => /^[א-ת]׳?\d+$/.test(room) ? `כיתה ${room}` : room;
const placeOf = b => b.room ? roomText(b.room) : b.notes || '';  // bookings from before classes were asked for have a note
const whatText = b => b.ids[0] === CART ? 'כל העגלה' : count(b.ids.length);

// Reads and writes the lesson in one step, so a clash with someone else is always caught.
// With a booking it adds or updates it, without one it removes it.
async function change(lesson, key, booking, mustExist) {
  await waking;
  const ref = fb.doc(db, 'lessons', lesson);
  const saved = await fb.runTransaction(db, async tx => {
    const { bookings, taken } = (await tx.get(ref)).data() || { bookings: {}, taken: [] };
    const mine = bookings[key];
    if (!mine && (mustExist || !booking)) { if (booking) throw new Error('ההזמנה הזאת כבר בוטלה'); return bookings; }
    delete bookings[key];
    let now = mine ? taken.filter(i => !mine.ids.includes(i)) : taken;
    if (booking) {
      const clash = Object.values(bookings)[0];  // there is one cart, and whoever comes first takes all of it
      if (clash) throw new Error(`${clash.name} כבר שם`);
      bookings[key] = booking; now = [...now, ...booking.ids];
    }
    tx.set(ref, { date: lesson.slice(0, 10), bookings, taken: now, change: key });
    return bookings;
  });
  // What was just saved shows at once, without waiting for the live update to come back.
  if (!user) return;
  const list = bookingsOf(lesson, saved), date = lesson.slice(0, 10);
  if (date >= today()) upcoming = { ...upcoming, [lesson]: list };
  if (date >= weekStart && date <= addDays(weekStart, 5)) week = { ...week, [lesson]: list };
  draw();
}
// A phone that slept keeps a dead connection, so coming back to the page opens a new one.
let waking = null, hiddenAt = 0;
function wake() {
  if (!user || waking) return;
  waking = fb.disableNetwork(db).then(() => fb.enableNetwork(db)).catch(() => {}).finally(() => { waking = null; });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now(); else if (Date.now() - hiddenAt > 5000) wake();
});
addEventListener('online', wake);
addEventListener('pageshow', e => { if (e.persisted) wake(); });
const newKey = () => fb.doc(fb.collection(db, 'lessons')).id;

/* ---------- the line at the top ---------- */
// Who has the cart this minute: null outside lessons.
function nowState() {
  const t = clock(), day = today(), list = slot => upcoming[idOf(day, slot)] || [];
  const on = SLOTS.findIndex(([a, b]) => t >= minutes(a) && t < minutes(b));
  if (on < 0 || weekday(day) === 6) return null;
  const holder = list(on)[0];
  if (!holder) return {};
  const end = SLOTS.findIndex((_, i) => i >= on && (list(i + 1)[0]?.uid !== holder.uid || placeOf(list(i + 1)[0]) !== placeOf(holder)));
  return { holder, until: SLOTS[end][1] };
}
function nowPart() {
  const now = nowState(), who = now?.holder;
  return now && h('span', { className: 'now' + (who ? '' : ' open') },
    who ? ['העגלה עכשיו אצל ', h('b', { className: 'hand', style: `--c:${color(who.name)}` }, who.name), who.room && ` ב${roomText(who.room)}`, ` עד ${now.until}`]
      : 'העגלה פנויה עכשיו');
}
// A shortcut to the nearest completely free lesson.
function nextFree() {
  for (let n = 0; n < 21; n++) {
    const date = addDays(today(), n), slot = weekday(date) === 6 ? -1 : SLOTS.findIndex((_, i) => !isPast(date, i) && !upcoming[idOf(date, i)]?.length);
    if (slot < 0) continue;
    const id = idOf(date, slot);
    return h('button', { className: 'ticket', 'data-focus': 'ticket', onclick: () => {
      shownDay = date;
      if (sunday(date) !== weekStart) showWeek(sunday(date), 'fromnext');
      picked.clear(); pick(id); ask();
    } }, 'הכי קרוב שפנוי: ', h('b', {}, `${dayText(date)}, שיעור ${slot + 1}`));
  }
  return null;
}
function mineLine() {
  const mine = Object.values(upcoming).flat().filter(b => b.mine && !isPast(b.date, b.slot)).sort((a, b) => a.lesson < b.lesson ? -1 : 1);
  if (!mine.length) return null;
  return h('div', { className: 'mine-line' }, h('span', {}, 'כבר שלך:'), mine.slice(0, 5).map(b =>
    h('button', { className: 'chip', onclick: () => { shownDay = b.date; if (sunday(b.date) !== weekStart) showWeek(sunday(b.date)); else draw(); openEditor([b]); } },
      `${dayText(b.date)}, שיעור ${b.slot + 1}`)), mine.length > 5 && h('span', {}, `ועוד ${mine.length - 5}`));
}

/* ---------- week ---------- */
function weekPart() {
  const days = DAYS.map((_, i) => addDays(weekStart, i)), day = today(), t = clock();
  const relative = { [sunday(day)]: 'השבוע', [addDays(sunday(day), 7)]: 'שבוע הבא', [addDays(sunday(day), -7)]: 'שבוע שעבר' }[weekStart];
  const fresh = new Set(Object.values(week).flat().map(b => b.key)), first = !seen;
  const cls = d => d === shownDay ? ' shown' : '';

  const cell = (date, slot) => {
    const id = idOf(date, slot), list = week[id] || [], past = isPast(date, slot);
    return h('div', { className: 'cell' + cls(date) + (past ? ' past' : '') + (date === day ? ' now-day' : '') + (AFTER_BREAK.includes(slot) ? ' break' : ''), 'data-day': date, 'data-cell': id },
      list.map(b => h('button', { className: 'card hand' + joins(date, slot, b) + (b.mine ? ' mine' : '') + (!first && !seen.has(b.key) ? ' new' : ''), style: `--c:${color(b.name)}`,
        'data-focus': b.key, onclick: () => b.mine && !past ? openEditor([b]) : bookingDialog(b) }, h('span', { className: 'who' }, b.name), b.mine && h('span', { className: 'yours' }, 'שלך'), b.ids[0] !== CART && h('small', {}, count(b.ids.length)), placeOf(b) && h('small', {}, placeOf(b)))),
      !past && !list.length && h('button', { className: 'free', style: `--c:${color(user.name)}`, 'data-focus': id,
        'aria-label': `יום ${DAYS[weekday(date)]} ${short(date)}, שיעור ${slot + 1}, פנוי`,
        'data-pick': id, 'aria-pressed': String(picked.has(id)), onclick: e => { if (!e.detail || !dragged) { pick(id); ask(); } } }, picked.has(id) ? h('span', { className: 'hand' }, user.name) : h('span', { className: 'plus', 'data-name': user.name }, '+')));
  };
  // Lessons in a row by the same teacher read as one block.
  const same = (a, b) => a && b && a.uid === b.uid && placeOf(a) === placeOf(b);
  const joins = (date, slot, b) => {
    const near = i => i >= 0 && i < SLOTS.length ? (week[idOf(date, i)] || [])[0] : null;
    return (!AFTER_BREAK.includes(slot) && same(b, near(slot - 1)) ? ' cont' : '')
      + (!AFTER_BREAK.includes(slot + 1) && same(b, near(slot + 1)) ? ' more' : '');
  };
  const full = d => SLOTS.filter((_, i) => (week[idOf(d, i)] || []).length).length / 6 * 100;
  const sheet = h('div', { className: 'sheet ' + slide + (weekReady ? '' : ' loading') }, h('div', { className: 'corner' }),
    days.map(d => h('div', { className: 'day' + (d === day ? ' today' : '') }, DAYS[weekday(d)], h('small', {}, short(d)))),
    SLOTS.map(([a, b], i) => [h('div', { className: 'hour' + (days.includes(day) && t >= minutes(a) && t < minutes(b) ? ' on' : '') + (AFTER_BREAK.includes(i) ? ' break' : '') },
      `שיעור ${i + 1}`, h('small', {}, `${a}-${b}`)), days.map(d => cell(d, i))]));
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
      nextFree(),
      weekStart !== firstWeek() && h('button', { className: 'today-btn', onclick: () => showWeek(firstWeek(), weekStart > firstWeek() ? 'fromprev' : 'fromnext') }, 'חזרה להיום'),
      h('button', { className: 'arrow', 'aria-label': 'שבוע קודם', 'data-focus': 'prev', onclick: () => showWeek(addDays(weekStart, -7), 'fromprev') }, '→'),
      h('button', { className: 'arrow', 'aria-label': 'שבוע הבא', 'data-focus': 'next', onclick: () => showWeek(addDays(weekStart, 7), 'fromnext') }, '←')),
    h('div', { className: 'daybar' }, days.map(d => h('button', { 'aria-pressed': String(d === shownDay), 'data-focus': 'd' + d,
      onclick: () => { slide = d > shownDay ? 'fromnext' : 'fromprev'; shownDay = d; draw(); } }, DAYS[weekday(d)], h('small', {}, short(d)), h('i', { style: `--full:${full(d)}%` })))),
    sheet);
}

/* ---------- taking the cart ---------- */
// A click on a free lesson asks to confirm, right there. More clicks, or dragging with a mouse, add lessons.
let drag = null, dragged = false;
const under = e => e.target.closest?.('[data-pick]')?.dataset.pick;
function pick(id, add = !picked.has(id)) {
  add ? picked.add(id) : picked.delete(id);
  if (editor && !editor.fresh) closeEditor();
  draw();
}
const ask = () => picked.size ? openEditor([...picked].sort().map(lesson => ({ lesson })), true, editor?.answers()) : closeEditor();
document.addEventListener('pointerdown', e => {
  dragged = false;
  const id = under(e);
  if (!id && !e.target.closest?.('#bubble')) closeEditor();
  if (!id || e.pointerType !== 'mouse' || e.button) return;
  dragged = true; drag = { add: !picked.has(id) }; pick(id, drag.add);
});
document.addEventListener('pointerover', e => {
  const id = drag && under(e);
  if (id && picked.has(id) !== drag.add) pick(id, drag.add);
});
document.addEventListener('pointerup', () => { if (drag) { drag = null; ask(); } });
document.addEventListener('pointercancel', () => { if (drag) { drag = null; ask(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeEditor(true); });

function lessonsText(items) {
  const byDay = {};
  for (const { lesson } of items) (byDay[lesson.slice(0, 10)] ||= []).push(+lesson.slice(-1) + 1);
  return Object.entries(byDay).map(([d, s]) => `${dayText(d)}, ${s.length > 1 ? 'שיעורים' : 'שיעור'} ${s.join(', ')}`).join(' · ');
}
// The bubble beside the lesson: fresh ones are taken from it, and your own are changed or freed.
function openEditor(items, fresh, room = items[0].room || '') {
  const moved = editor && editor.fresh && fresh;
  if (!moved) closeEditor();
  const error = h('p', { className: 'problem', role: 'alert' });
  // One column for each grade, and whatever is not a class under them.
  const grades = {}, places = [];
  for (const r of rooms) { const g = /^([א-ת]׳?)\d+$/.exec(r); g ? (grades[g[1]] ||= []).push(r) : places.push(r); }
  let elsewhere = !!room && !rooms.includes(room);
  const other = h('input', { className: 'note', placeholder: 'איפה? למשל: ספרייה', 'aria-label': 'מקום אחר', maxLength: 40, value: elsewhere ? room : '', hidden: !elsewhere,
    oninput: () => { room = other.value.trim(); show(); }, onkeydown: e => { if (e.key === 'Enter') go.click(); } });
  const choice = (text, value) => h('button', { className: 'room', 'data-room': value, onclick: () => {
    elsewhere = value === '*'; other.hidden = !elsewhere; room = elsewhere ? other.value.trim() : value; show(); placeEditor(); if (elsewhere) other.focus({ preventScroll: true });
  } }, text);
  const list = h('div', { className: 'rooms', role: 'group', 'aria-label': 'לאיזו כיתה?' },
    h('div', { className: 'grades' }, Object.values(grades).map(g => h('div', {}, g.map(r => choice(r, r))))),
    h('div', { className: 'places-row' }, places.map(r => choice(r, r)), choice('מקום אחר', '*')));
  const show = () => {
    list.querySelectorAll('.room').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.room === (elsewhere ? '*' : room))));
    go.disabled = !room;
  };
  const save = async () => {
    go.disabled = me.busy = true; error.textContent = '';
    const wanted = items.map(i => ({ ...i, key: i.key || newKey(), booking: { uid: user.uid, name: user.name, room, ids: [CART] } }));
    const results = await Promise.allSettled(wanted.map(i => change(i.lesson, i.key, i.booking, !fresh)));
    me.busy = false;
    const done = wanted.filter((_, i) => results[i].status === 'fulfilled'), failed = results.find(r => r.status === 'rejected');
    if (fresh) for (const i of done) picked.delete(i.lesson);
    if (failed) {
      const why = (done.length ? 'חלק מהשיעורים לא נשמרו. ' : '') + explain(failed.reason);
      if (editor !== me) return toast(why);
      if (done.length) { closeEditor(); return toast(why); }
      error.textContent = why; go.disabled = false; return placeEditor();
    }
    if (editor === me) closeEditor();
    draw();
    toast(fresh ? `יש! ${lessonsText(items)}` : 'עודכן', fresh && 'ביטול', () => Promise.all(done.map(i => change(i.lesson, i.key))));
  };
  const free = async e => {
    e.target.disabled = true;
    try {
      await Promise.all(items.map(i => change(i.lesson, i.key))); closeEditor();
      toast('השיעור התפנה', items.every(b => b.room) && 'החזרה', () => Promise.all(items.map(b => change(b.lesson, newKey(), { uid: user.uid, name: user.name, room: b.room, ids: [CART] }))));
    } catch (err) { error.textContent = explain(err); e.target.disabled = false; }
  };
  const go = h('button', { className: 'btn go', onclick: save }, fresh ? 'לוקחים!' : 'שמירה');
  const box = h('div', { className: 'bubble', role: 'dialog', tabIndex: -1, 'aria-label': lessonsText(items), style: moved ? 'animation:none' : '' },
    h('b', { className: 'title' }, lessonsText(items)),
    h('p', { className: 'say' }, items.length === 1 ? `${SLOTS[+items[0].lesson.slice(-1)].join(' עד ')}, ` : '', fresh ? 'לאיזו כיתה?' : 'העגלה שמורה לך'),
    list, other, error,
    h('div', { className: 'ends' }, go, fresh ? h('button', { className: 'quiet', onclick: () => closeEditor(true) }, 'לא עכשיו') : h('button', { className: 'quiet red', onclick: free }, 'לבטל את ההזמנה')));
  const me = editor = { items, fresh, box, week: weekStart, answers: () => room };
  show(); $('bubble').replaceChildren(box);
  draw();
  if (editor === me) { box.focus({ preventScroll: true }); box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
}
function closeEditor(back) {
  if (!editor) return;
  const { items, fresh } = editor;
  editor = null; $('bubble').replaceChildren();
  if (fresh) { picked.clear(); draw(); }
  document.querySelectorAll('.editing').forEach(el => el.classList.remove('editing'));
  if (back) document.querySelector(`[data-focus="${items[0].key || items[0].lesson}"]`)?.focus({ preventScroll: true });
}
// Keeps the bubble by its lesson, and up to date when someone takes the lesson meanwhile.
function placeEditor() {
  if (!editor || editor.busy) return;
  const { items, fresh, box } = editor;
  if (fresh) {
    const left = items.filter(i => !at(i.lesson).length && !isPast(i.lesson.slice(0, 10), +i.lesson.slice(-1)));
    if (left.length < items.length) {
      toast('שיעור שבחרת נתפס הרגע, אז הורדנו אותו');
      picked = new Set(left.map(i => i.lesson)); return ask();
    }
  } else if (!items.every(i => at(i.lesson).some(b => b.key === i.key))) return closeEditor();
  const cell = document.querySelector(`[data-cell="${items.at(-1).lesson}"]`), r = cell?.getBoundingClientRect();
  if (!r?.width) { if (editor.week !== weekStart || innerWidth <= 760) closeEditor(); return; }
  for (const i of items) document.querySelector(`[data-focus="${i.key}"]`)?.classList.add('editing');
  const w = box.offsetWidth, tall = box.offsetHeight, room = document.documentElement.clientWidth;
  const fit = (v, max) => Math.max(10, Math.min(v, max - 10));
  let left = r.left - w - 14, top = fit(r.top + r.height / 2 - tall / 2, innerHeight - tall), turn = 45;  // beside the lesson
  if (left < 10) { left = r.right + 14; turn = 225; }
  if (left + w > room - 10) {  // no room on a phone: above it or under it
    left = fit(r.left + (r.width - w) / 2, room - w);
    const above = r.bottom + 14 + tall > innerHeight && r.top - tall - 14 > 0;
    top = above ? r.top - tall - 14 : r.bottom + 14; turn = above ? 135 : -45;
  }
  const side = turn === 45 || turn === 225, within = (v, max) => Math.max(26, Math.min(v, max - 32));
  // The pointer sits on the edge that faces the lesson.
  box.style.setProperty('--x', `${side ? (turn === 45 ? w - 6 : 0) : within(r.left + r.width / 2 - left, w)}px`);
  box.style.setProperty('--y', `${side ? within(r.top + r.height / 2 - top, tall) : turn === 135 ? tall - 6 : 0}px`);
  box.style.setProperty('--turn', `${turn}deg`);
  box.style.left = `${left + scrollX}px`; box.style.top = `${top + scrollY}px`;
}
addEventListener('resize', placeEditor);

/* ---------- where the computers are, for the admin only ---------- */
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
  if (!computers.length) return null;
  return h('section', { className: 'where' }, h('h3', {}, 'איפה המחשבים כרגע?'),
    h('p', {}, inside.length ? `${parts.join(', ')}. לוחצים על מחשב כדי לעדכן.` : ''),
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
      h('button', { className: 'quiet red', onclick: async () => {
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
    h('p', { className: 'say' }, whatText(b), b.ids[0] !== CART && `: ${b.ids.join(', ')}`, placeOf(b) && h('br'), placeOf(b)), error,
    h('div', { className: 'ends' }, canCancel && h('button', { className: 'btn go', onclick: async e => {
      e.target.disabled = true;
      try {
        await change(b.lesson, b.key); close();
        const { uid, name, room } = b;
        toast('השיעור התפנה', b.mine && room && 'החזרה', () => change(b.lesson, newKey(), { uid, name, room, ids: [CART] }));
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
// Everyone who signed in or booked, with how many lessons they took.
function peoplePart() {
  const all = {};
  for (const [uid, t] of Object.entries(tally || {})) all[uid] = { uid, ...t };
  for (const p of [...Object.entries(blocked).map(([uid, b]) => ({ uid, ...b })), ...people]) all[p.uid] = { n: 0, ...all[p.uid], ...p };
  const rows = Object.values(all).sort((a, b) => !!blocked[b.uid] - !!blocked[a.uid] || b.n - a.n || a.name.localeCompare(b.name, 'he'));
  return h('ul', { className: 'people' }, rows.map(p => h('li', { className: blocked[p.uid] ? 'off' : '' },
    h('span', {}, h('b', {}, p.name), p.email && h('small', { dir: 'ltr' }, p.email)),
    h('span', { className: 'took' }, blocked[p.uid] ? 'חסום' : !tally ? '' : p.n === 1 ? 'שיעור אחד' : `${p.n} שיעורים`),
    p.uid === user.uid ? h('span', { className: 'took' }, 'מנהל') : h('button', { className: 'quiet' + (blocked[p.uid] ? '' : ' red'), 'data-focus': 'b' + p.uid, onclick: () => blocked[p.uid] ? unblock(p) : blockDialog(p) }, blocked[p.uid] ? 'ביטול חסימה' : 'חסימה'))));
}
async function unblock(p) {
  try { await fb.deleteDoc(fb.doc(db, 'blocked', p.uid)); toast(`החסימה של ${p.name} בוטלה`); } catch (err) { toast(explain(err)); }
}
function blockDialog(p) {
  const ahead = Object.values(upcoming).flat().filter(b => b.uid === p.uid && !isPast(b.date, b.slot));
  const error = h('p', { className: 'problem', role: 'alert' });
  const block = free => async e => {
    e.target.disabled = true;
    try {
      await fb.setDoc(fb.doc(db, 'blocked', p.uid), { name: p.name, email: p.email || '' });
      if (free) await Promise.all(ahead.map(b => change(b.lesson, b.key)));
      close(); toast(`${p.name} נחסם`, 'ביטול חסימה', () => fb.deleteDoc(fb.doc(db, 'blocked', p.uid)));
    } catch (err) { error.textContent = explain(err); e.target.disabled = false; }
  };
  const some = ahead.length === 1 ? 'השיעור שהוזמן' : `${ahead.length} השיעורים שהוזמנו`;
  openDialog(`לחסום את ${p.name}?`, 'החשבון הזה לא יוכל לראות את הלוח או להזמין. אפשר לבטל את החסימה בכל רגע.', error,
    h('div', { className: 'ends' }, ahead.length > 0 && h('button', { className: 'btn go', onclick: block(true) }, `לחסום ולפנות את ${some}`),
      h('button', { className: ahead.length ? 'btn' : 'btn go', onclick: block(false) }, ahead.length ? 'רק לחסום' : 'לחסום'), h('button', { className: 'quiet', onclick: close }, 'לא עכשיו')));
}
function adminPart() {
  const name = h('input', { maxLength: 30, placeholder: 'למשל: 31' }), inCart = h('input', { type: 'checkbox', checked: true }), list = h('textarea', { rows: 3, value: rooms.join(', ') });
  const act = fn => async e => { try { await fn(e); } catch (err) { toast(explain(err)); } };
  return h('details', { className: 'admin', open: adminOpen, ontoggle: act(async e => {
    if (adminOpen === e.target.open) return;
    adminOpen = e.target.open;
    if (!adminOpen) return;
    const n = {};
    Object.values(lessons(await fb.getDocs(fb.collection(db, 'lessons')))).flat().forEach(b => { (n[b.uid] ||= { name: b.name, n: 0 }).n++; });
    tally = n; draw();
  }) }, h('summary', {}, 'ניהול'),
  cartPart(),
  h('h3', {}, 'משתמשים'),
  peoplePart(),
  h('h3', {}, 'מחשב חדש'),
  h('label', { className: 'field', style: 'max-width:260px' }, 'מספר או שם', name), h('label', { style: 'display:block;margin-bottom:12px' }, inCart, ' יושב בעגלה'),
  h('button', { className: 'btn', onclick: act(async () => {
    const number = name.value.trim();
    if (!number) return name.focus();
    if (computers.some(c => c.number === number)) throw new Error(`${number} כבר ברשימה`);
    await fb.addDoc(fb.collection(db, 'computers'), { number, name: /^\d+$/.test(number) ? `מחשב ${number}` : number, location: 'עגלה', status: 'active', inCart: inCart.checked, notes: '' });
    name.blur(); draw();  // the list is not redrawn while someone types in it
    toast(`${number} נוסף`);
  }) }, 'הוספה'),
  h('h3', {}, 'כיתות ומקומות'),
  h('label', { className: 'field' }, 'מפרידים בפסיק. אפשר להוסיף גם ספרייה, מעבדה וכדומה', list),
  h('button', { className: 'btn', onclick: act(async () => {
    const next = [...new Set(list.value.split(/[,\n]/).map(r => r.trim()).filter(Boolean))];
    if (!next.length || next.length > 80 || next.some(r => r.length > 40)) throw new Error('צריך לפחות כיתה אחת, עד 80 כיתות, ועד 40 אותיות בכל שם');
    await fb.setDoc(fb.doc(db, 'settings', 'rooms'), { rooms: next });
    list.blur(); draw(); toast('הרשימה נשמרה');
  }) }, 'שמירת הרשימה'));
}

/* ---------- page ---------- */
function draw() {
  if (!user) return;
  // Redrawing keeps the keyboard focus, and anything being typed, where it was.
  mixColors();
  const active = document.activeElement, focus = active?.dataset?.focus;
  const typing = active?.closest?.('.admin') && /^(INPUT|TEXTAREA)$/.test(active.tagName);
  if (!typing) $('main').replaceChildren(h('div', { className: 'page' },
    h('div', { className: 'wrap' },
      h('header', { className: 'top' }, h('b', { className: 'brand' }, h('span', { className: 'logo', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'עגלת המחשבים'), nowPart(), h('span', { className: 'me' }, `${user.name} `, h('button', { className: 'quiet', onclick: () => fb.signOut(auth) }, 'יציאה'))),
      weekPart(), mineLine(), user.admin && adminPart())));
  placeEditor();
  if (focus && document.activeElement !== active) {
    const el = document.querySelector(`[data-focus="${CSS.escape(focus)}"]`);
    el?.focus({ preventScroll: true });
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
  $('main').replaceChildren(h('div', { className: 'door' }, h('div', { className: 'words' },
    h('h1', {}, 'מי לוקח את העגלה?'), h('p', {}, 'כאן רואים אצל מי המחשבים, ולוקחים אותם לשיעור. כל הקודם זוכה.'),
    h('button', { className: 'btn go', onclick: login }, 'כניסה עם Google'), h('p', { id: 'loginError', className: 'problem', role: 'alert', style: 'margin:12px 0 0' })),
  h('div', { className: 'buggy arrive', 'aria-hidden': 'true' }, h('div', { className: 'frame' }, Array.from({ length: 15 }, (_, i) =>
    h('i', { style: `--i:${i}` }))), h('div', { className: 'wheels' }, h('i'), h('i')))));
}
const problem = text => $('main').replaceChildren(h('p', { className: 'wait' }, text));

async function start() {
  if (!settings) return problem('האתר עוד בהקמה');
  // Google sign-in is allowed on the site's own address, so GitHub Pages visitors go there.
  if (location.hostname.endsWith('.github.io')) return location.replace(settings.address);
  try { await connect(); } catch { return problem('לא הצלחנו לטעון את האתר. כדאי לבדוק את האינטרנט ולרענן'); }
  fb.onAuthStateChanged(auth, async account => {
    stopBlock?.(); stopBlock = null; reset();
    if (!account) return door();
    try {
      const admin = await fb.getDoc(fb.doc(db, 'admin', 'check')).then(() => true, err => { if (err.code === 'permission-denied') return false; throw err; });
      const me = { uid: account.uid, name: account.displayName || account.email, admin };
      // So the admin can see who uses the site. Nobody else can read this.
      fb.setDoc(fb.doc(db, 'people', me.uid), { name: me.name, email: account.email }).catch(() => {});
      const enter = () => { reset(); user = me; listen(); };
      if (admin) return enter();
      // Watched live, so blocking and unblocking work at once on an open page.
      stopBlock = fb.onSnapshot(fb.doc(db, 'blocked', me.uid), s => { if (s.exists()) { reset(); shut(); } else if (!user) enter(); }, err => problem(explain(err)));
    } catch (err) { problem(explain(err)); }
  });
}
let stopBlock = null;
function reset() {
  stops.forEach(stop => stop()); stopWeek?.(); stops = []; stopWeek = null;
  user = null; computers = []; computersReady = false; week = {}; upcoming = {}; rooms = ROOMS; people = []; blocked = {}; tally = null; adminOpen = false; editor = null;
  picked.clear(); $('bubble').replaceChildren(); if ($('dialog').open) close();
}
const shut = () => $('main').replaceChildren(h('div', { className: 'wait' }, h('h2', {}, 'החשבון הזה חסום'), h('p', { style: 'margin:8px 0 20px' }, 'אי אפשר להזמין ממנו את העגלה. לבירור פונים למנהל האתר.'),
  h('button', { className: 'btn', onclick: () => fb.signOut(auth) }, 'יציאה')));
setInterval(() => { if (user && !$('dialog').open && document.activeElement?.tagName !== 'INPUT') draw(); }, 60000);  // keeps "now" true
start();
