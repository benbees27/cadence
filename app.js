import { parse, describe, lint, nextRuns, dstChanges, runDays, wallMs, wallFields, weekdayOf, clock, CronError, FIELDS, MONTH_NAMES, DAY_NAMES } from './src/cron.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = (a) => a.map((s) => s.slice(0, 3));
const MON = short(MONTH_NAMES), DOW = short(DAY_NAMES);

const EXAMPLES = ['*/15 9-17 * * 1-5', '30 2 * * *', '0 0 1,15 * 5', '0 9 */2 * 1', '*/7 * * * *', '0 0 31 * *', '0 0 29 2 *', '@weekly'];
const local = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const zones = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return [local]; } })();
if (!zones.includes('UTC')) zones.unshift('UTC');
if (!zones.includes(local)) zones.unshift(local);

const zoneSel = $('zone');
for (const z of zones) zoneSel.append(new Option(z === local ? `${z} (yours)` : z, z));

// state lives in the URL hash so a link shows the same schedule
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get('cron')) $('expr').value = hash.get('cron');
zoneSel.value = zones.includes(hash.get('tz')) ? hash.get('tz') : local;

for (const ex of EXAMPLES) {
  const b = el('button', '', ex);
  b.type = 'button';
  b.onclick = () => { $('expr').value = ex; render(); };
  $('examples').append(b);
}

function fieldText(f, key) {
  if (f.all) return 'every';
  const name = key === 'month' ? (v) => MON[v - 1] : key === 'weekday' ? (v) => DOW[v] : String;
  const v = f.values;
  return v.length > 8 ? `${v.slice(0, 6).map(name).join(' ')} … (${v.length})` : v.map(name).join(' ');
}

const offsetText = (mins) => `UTC${mins < 0 ? '−' : '+'}${clock(Math.floor(Math.abs(mins) / 60), Math.abs(mins) % 60)}`;
function fromNow(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `in ${m} min`;
  if (m < 48 * 60) { const h = Math.floor(m / 60), r = m % 60; return `in ${h} h${r ? ` ${r} min` : ''}`; }
  if (m < 7 * 1440) { const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return `in ${d} d${h ? ` ${h} h` : ''}`; }
  const d = Math.round(m / 1440);
  return d < 365 ? `in ${d} days` : `in ${(d / 365.25).toFixed(1)} years`;
}
const dateText = (w) => `${DOW[weekdayOf(w.y, w.mo, w.d)]} ${w.d} ${MON[w.mo - 1]} ${w.y}`;

function render() {
  const text = $('expr').value, zone = zoneSel.value;
  history.replaceState(null, '', `#${new URLSearchParams({ cron: text.trim(), tz: zone })}`);
  let s, error = null;
  try { s = parse(text); } catch (e) { if (!(e instanceof CronError)) throw e; error = e; }
  $('expr').setAttribute('aria-invalid', String(!!error));
  document.querySelector('.runs').hidden = !!error;

  // the five field chips, read straight off the text so they show even when one field is wrong
  const raw = text.trim().split(/\s+/);
  $('fields').replaceChildren(...FIELDS.map((f, i) => {
    const c = el('div', `field${error && error.field === i ? ' bad' : ''}`);
    c.append(el('b', '', f.label), el('span', '', s ? fieldText(s[f.key], f.key) : raw[i] ?? '–'));
    return c;
  }));
  $('says').className = error ? 'says bad' : 'says';
  $('says').textContent = error ? error.message : `${describe(s)}.`;
  $('notes').replaceChildren(...(s ? lint(s) : []).map((n) => el('li', '', n.text)));
  if (error) { $('runs').replaceChildren(); $('dst').replaceChildren(); $('year').replaceChildren(); $('day-count').textContent = ''; return; }

  // next runs
  const now = Date.now();
  const runs = nextRuns(s, { from: now, zone, count: 12 });
  const offs = runs.map((r) => (wallMs(zone, r.at) - Math.floor(r.at / 60000) * 60000) / 60000);
  $('runs').replaceChildren(...runs.map((r, i) => {
    const tr = el('tr', i > 0 && offs[i] !== offs[i - 1] ? 'shift' : '');
    const t = el('td', 'time', clock(r.wall.h, r.wall.mi));
    if (r.repeat) t.append(el('span', 'pill', r.repeat === 1 ? 'first time' : 'again'));
    tr.append(el('td', '', dateText(r.wall)), t, el('td', 'off', offsetText(offs[i])), el('td', 'rel', fromNow(r.at - now)));
    return tr;
  }));
  if (!runs.length) {
    const td = el('td', 'empty', 'This schedule never runs: no date matches it in the next 400 years.');
    td.colSpan = 4;
    $('runs').append(el('tr')); $('runs').lastChild.append(td);
  }

  // what the clock changes in the next year do to it
  const changes = dstChanges(s, zone, now, 366);
  const items = changes.map((c) => {
    const w = wallFields(zone, c.at), when = dateText(w);
    const span = `${clock(c.windowStart.h, c.windowStart.mi)}–${clock(c.windowEnd.h, c.windowEnd.mi)}`;
    const times = c.times.map((t) => clock(t.h, t.mi));
    if (!times.length) return `${when}: the clocks ${c.kind === 'skipped' ? 'skip' : 'repeat'} ${span}, which this schedule doesn't touch.`;
    const list = times.length > 4 ? `${times.slice(0, 4).join(', ')} and ${times.length - 4} more` : times.join(', ');
    return c.kind === 'skipped' ? `${when}: the clocks skip ${span}, so ${list} won't run that day.` : `${when}: the clocks repeat ${span}, so ${list} will run twice.`;
  });
  const ul = el('ul', 'dst');
  ul.append(...(items.length ? items : [`${zone} has no clock changes in the next year.`]).map((t) => el('li', '', t)));
  $('dst').replaceChildren(ul);

  // twelve months of days
  const today = wallFields(zone, now);
  const first = { y: today.y, mo: today.mo, d: 1 };
  const end = new Date(Date.UTC(today.y, today.mo - 1 + 12, 1)), days = Math.max(Math.round((end - Date.UTC(today.y, today.mo - 1, 1)) / 86400000), today.d - 1 + 365);
  const all = runDays(s, first, days);
  const ahead = all.filter((d) => Date.UTC(d.y, d.mo - 1, d.d) >= Date.UTC(today.y, today.mo - 1, today.d));
  const count = ahead.slice(0, 365).filter((d) => d.runs).length;
  $('day-count').textContent = `Runs on ${count} of the next 365 days`;
  const months = [];
  for (let m = 0; m < 12; m++) {
    const days = all.filter((d) => d.y === first.y + Math.floor((first.mo - 1 + m) / 12) && d.mo === ((first.mo - 1 + m) % 12) + 1);
    const box = el('div', 'month');
    box.append(el('h3', '', `${MONTH_NAMES[days[0].mo - 1]} ${days[0].y}`));
    const cal = el('div', 'cal');
    for (const n of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) cal.append(el('i', '', n));
    const lead = (weekdayOf(days[0].y, days[0].mo, 1) + 6) % 7; // Monday first
    for (let i = 0; i < lead; i++) cal.append(el('span'));
    for (const d of days) {
      const isToday = d.y === today.y && d.mo === today.mo && d.d === today.d;
      const c = el('span', [d.runs && 'on', isToday && 'today'].filter(Boolean).join(' '), d.d);
      c.title = `${dateText(d)}${d.runs ? ': runs' : ''}`;
      cal.append(c);
    }
    box.append(cal);
    months.push(box);
  }
  $('year').replaceChildren(...months);
}

$('expr').addEventListener('input', render);
zoneSel.addEventListener('change', render);
render();
setInterval(render, 60000); // keep "from now" honest
