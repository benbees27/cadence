// Cron, as Vixie cron (the cron on most Linux systems) defines it: five fields, lists, ranges,
// steps, month and weekday names, 7 as Sunday, the @daily-style macros, and the rule that when
// both day of month and day of week are restricted a day matches if EITHER does.
// Times are wall-clock times in a time zone; nextRuns turns them into real instants, so a time
// skipped by a daylight-saving jump has no run and a time that happens twice runs twice.

export class CronError extends Error {
  constructor(message, field = -1) { super(message); this.field = field; }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const FIELDS = [
  { key: 'minute', label: 'minute', min: 0, max: 59 },
  { key: 'hour', label: 'hour', min: 0, max: 23 },
  { key: 'day', label: 'day of month', min: 1, max: 31 },
  { key: 'month', label: 'month', min: 1, max: 12, names: MONTHS, base: 1 },
  { key: 'weekday', label: 'day of week', min: 0, max: 7, names: DAYS, base: 0 },
];
export const MACROS = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' };

function parseField(text, f, index) {
  const set = new Set(), items = [];
  const Label = f.label[0].toUpperCase() + f.label.slice(1);
  const value = (s) => {
    let v;
    if (/^\d+$/.test(s)) v = +s;
    else if (f.names && f.names.includes(s.toLowerCase())) v = f.names.indexOf(s.toLowerCase()) + f.base;
    else throw new CronError(f.names ? `"${s}" is not a ${f.label} number or name.` : `"${s}" is not a number.`, index);
    if (v < f.min || v > f.max) throw new CronError(`${Label} must be ${f.min} to ${f.max}${f.key === 'weekday' ? ' (0 and 7 are both Sunday)' : ''}; got ${v}.`, index);
    return v;
  };
  const top = f.key === 'weekday' ? 6 : f.max;
  for (const item of text.split(',')) {
    const m = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/i.exec(item);
    if (!m) throw new CronError(item ? `"${item}" is not a valid ${f.label} value.` : `The ${f.label} field has an empty list item.`, index);
    const star = m[1] === '*';
    let lo = f.min, hi = top;
    if (!star) {
      const [a, b] = m[1].split('-');
      lo = value(a);
      hi = b != null ? value(b) : m[2] ? top : lo; // "5/15" means 5 to the end, every 15th
    }
    const step = m[2] != null ? +m[2] : 1;
    if (step < 1) throw new CronError(`A step of ${m[2]} never moves; use 1 or more.`, index);
    if (lo > hi) throw new CronError(`The range ${m[1]} runs backwards. Cron ranges can't wrap around; write it as two ranges joined by a comma.`, index);
    for (let v = lo; v <= hi; v += step) set.add(f.key === 'weekday' && v === 7 ? 0 : v);
    items.push({ star, lo, hi, step, single: !star && !m[1].includes('-') && m[2] == null });
  }
  const size = f.key === 'weekday' ? 7 : f.max - f.min + 1;
  // Vixie decides the day-of-month / day-of-week rule by whether the field text starts with "*"
  return { text, set, values: [...set].sort((a, b) => a - b), items, star: text.startsWith('*'), all: set.size === size };
}

export function parse(expr) {
  const src = String(expr).trim();
  if (!src) throw new CronError('Type a cron expression, such as 30 9 * * 1-5.');
  if (src.toLowerCase() === '@reboot') throw new CronError('@reboot runs once when the machine starts, so it has no schedule.');
  const text = MACROS[src.toLowerCase()] ?? src;
  if (text.startsWith('@')) throw new CronError(`${src} is not a cron macro. The macros are ${Object.keys(MACROS).join(', ')} and @reboot.`);
  const parts = text.split(/\s+/);
  if (parts.length !== 5) {
    const hint = parts.length === 6 ? ' Six fields usually means seconds come first (Quartz, Spring) or a user name comes sixth (/etc/crontab).' : parts.length === 7 ? ' Seven fields is the Quartz format, with seconds and a year.' : '';
    throw new CronError(`Cron needs 5 fields: minute, hour, day of month, month, day of week. This has ${parts.length}.${hint}`);
  }
  const s = { source: src, expanded: text };
  parts.forEach((p, i) => { s[FIELDS[i].key] = parseField(p, FIELDS[i], i); });
  return s;
}

// ---------- calendar ----------
export const daysIn = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
export const weekdayOf = (y, mo, d) => new Date(Date.UTC(y, mo - 1, d)).getUTCDay();

export function dayMatches(s, y, mo, d) {
  const dm = s.day.set.has(d), wm = s.weekday.set.has(weekdayOf(y, mo, d));
  return s.day.star || s.weekday.star ? dm && wm : dm || wm;
}

// Every matching wall-clock time from wall time `from` on, in order. Gives up after 400 years
// (the Gregorian calendar repeats every 400), so running out means the schedule never runs.
export function* wallTimes(s, from) {
  for (let y = from.y; y <= from.y + 400; y++) {
    for (const mo of s.month.values) {
      if (y === from.y && mo < from.mo) continue;
      const firstMonth = y === from.y && mo === from.mo, dim = daysIn(y, mo);
      for (let d = firstMonth ? from.d : 1; d <= dim; d++) {
        if (!dayMatches(s, y, mo, d)) continue;
        const firstDay = firstMonth && d === from.d;
        for (const h of s.hour.values) {
          if (firstDay && h < from.h) continue;
          for (const mi of s.minute.values) {
            if (firstDay && h === from.h && mi < from.mi) continue;
            yield { y, mo, d, h, mi };
          }
        }
      }
    }
  }
}

// ---------- time zones ----------
const formats = new Map();
const minute = (t) => Math.floor(t / 60000) * 60000;
// The wall-clock time in `zone` at instant t, as if it were a UTC time, to the minute.
export function wallMs(zone, t) {
  if (zone === 'UTC') return minute(t);
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    formats.set(zone, f);
  }
  const p = {};
  for (const { type, value } of f.formatToParts(t)) p[type] = +value;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute);
}
const fieldsOf = (ms) => { const d = new Date(ms); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
export const wallFields = (zone, t) => fieldsOf(wallMs(zone, t));
export const wallToMs = (w) => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);

// The instants at which the clock in `zone` reads w: none in a spring-forward gap, two in a
// fall-back overlap, otherwise one.
export function toInstants(zone, w) {
  const W = wallToMs(w);
  if (zone === 'UTC') return [W];
  const offsets = new Set([-86400000, 0, 86400000].map((dt) => wallMs(zone, W + dt) - minute(W + dt)));
  const out = new Set();
  for (const o of offsets) if (wallMs(zone, W - o) === W) out.add(W - o);
  return [...out].sort((a, b) => a - b);
}

// The next `count` runs at or after instant `from` (rounded up to a whole minute).
export function nextRuns(s, { from = Date.now(), zone = 'UTC', count = 10 } = {}) {
  const start = Math.ceil(from / 60000) * 60000;
  // begin a few wall-clock hours early: after a fall-back, a wall time already passed comes round again
  const out = [];
  for (const w of wallTimes(s, wallFields(zone, start - 3 * 3600000))) {
    const ins = toInstants(zone, w);
    ins.forEach((u, k) => { if (u >= start) out.push({ at: u, wall: w, repeat: ins.length > 1 ? k + 1 : 0 }); });
    if (out.length >= count) {
      out.sort((a, b) => a.at - b.at);
      // no UTC offset exceeds 14 hours, so later wall times can't be earlier instants than this
      if (wallToMs(w) - 14 * 3600000 > out[count - 1].at) break;
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(0, count);
}

// Clock changes in `zone` between two instants: when, and the UTC offset in minutes before and after.
export function clockChanges(zone, from, to) {
  if (zone === 'UTC') return [];
  const off = (t) => (wallMs(zone, t) - minute(t)) / 60000;
  const out = [];
  let o = off(from);
  for (let u = from + 3600000; u <= to; u += 3600000) {
    const o2 = off(u);
    if (o2 === o) continue;
    let lo = u - 3600000, hi = u;
    while (hi - lo > 60000) { const mid = minute((lo + hi) / 2); if (off(mid) === o) lo = mid; else hi = mid; }
    out.push({ at: hi, before: o, after: o2 });
    o = o2;
  }
  return out;
}

// What each clock change in the next `days` days does to this schedule: the wall-clock times
// it skips (spring forward) or runs twice (fall back).
export function dstChanges(s, zone, from, days = 366) {
  return clockChanges(zone, from, from + days * 86400000).map((c) => {
    const a = minute(c.at) + Math.min(c.before, c.after) * 60000;
    const b = a + Math.abs(c.after - c.before) * 60000;
    const times = [];
    for (const w of wallTimes(s, fieldsOf(a))) {
      if (wallToMs(w) >= b) break;
      times.push(w);
    }
    return { at: c.at, kind: c.after > c.before ? 'skipped' : 'twice', minutes: Math.abs(c.after - c.before), windowStart: fieldsOf(a), windowEnd: fieldsOf(b), times };
  });
}

// Whether the schedule runs on each of the `days` calendar days from wall date `from`.
export function runDays(s, from, days) {
  const t0 = Date.UTC(from.y, from.mo - 1, from.d), out = [];
  for (let i = 0; i < days; i++) {
    const w = fieldsOf(t0 + i * 86400000);
    out.push({ ...w, runs: s.month.set.has(w.mo) && dayMatches(s, w.y, w.mo, w.d) });
  }
  return out;
}

// ---------- words ----------
const pad = (n) => String(n).padStart(2, '0');
export const clock = (h, m) => `${pad(h)}:${pad(m)}`;
const ordinal = (n) => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
export const joinWords = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
function itemWords(i, unit, fmt) {
  if (i.star) return i.step > 1 ? `every ${ordinal(i.step)} ${unit}` : `every ${unit}`;
  if (i.single) return fmt(i.lo);
  if (i.step === 1) return `${fmt(i.lo)} through ${fmt(i.hi)}`;
  return `every ${ordinal(i.step)} ${unit} from ${fmt(i.lo)} through ${fmt(i.hi)}`;
}
function hourWords(i) {
  if (i.single) return `hour ${i.lo}`;
  if (!i.star && i.step === 1) return `hours ${i.lo} through ${i.hi}`;
  return itemWords(i, 'hour', String);
}
const onlyStep = (f) => (f.items.length === 1 && f.items[0].star && f.items[0].step > 1 ? f.items[0].step : 0);

function timeWords(M, H) {
  const simpleM = M.items.every((i) => i.single), simpleH = H.items.every((i) => i.single);
  if (M.all && H.all) return 'Every minute';
  if (simpleM && simpleH && M.values.length * H.values.length <= 6) return `At ${joinWords(H.values.flatMap((h) => M.values.map((m) => clock(h, m))))}`;
  if (simpleM && M.values.length === 1 && H.all) return M.values[0] === 0 ? 'At the start of every hour' : `At ${M.values[0]} minutes past every hour`;
  const mStep = onlyStep(M), hStep = onlyStep(H), every = M.all || mStep;
  const lead = M.all ? 'Every minute' : mStep ? `Every ${mStep} minutes`
    : simpleM ? `At minute${M.values.length > 1 ? 's' : ''} ${joinWords(M.values.map(String))}`
    : `At minute ${joinWords(M.items.map((i) => itemWords(i, 'minute', String)))}`;
  const range = H.items.length === 1 && !H.items[0].star && H.items[0].step === 1 ? H.items[0] : null;
  if (H.all) return lead + (every ? '' : ' past every hour');
  if (hStep) return lead + (every ? ` of every ${ordinal(hStep)} hour` : ` past every ${ordinal(hStep)} hour`);
  if (range) return `${lead} from ${clock(range.lo, 0)} to ${clock(range.hi, 59)}`;
  return `${lead} ${every ? 'during' : 'past'} ${joinWords(H.items.map(hourWords))}`;
}

export function describe(s) {
  const parts = [timeWords(s.minute, s.hour)];
  // both fields written without "*" and either covers every day: cron's OR rule makes that every day
  const everyDay = !s.day.star && !s.weekday.star && (s.day.all || s.weekday.all);
  if (!everyDay) {
    const dayStep = onlyStep(s.day);
    const dom = !s.day.all && (dayStep ? `on every ${ordinal(dayStep)} day of the month` : `on day ${joinWords(s.day.items.map((i) => itemWords(i, 'day', String)))} of the month`);
    const dow = !s.weekday.all && `on ${joinWords(s.weekday.items.map((i) => itemWords(i, 'day', (v) => DAY_NAMES[v % 7])))}`;
    if (dom && dow) parts.push(!s.day.star && !s.weekday.star ? `${dom} or ${dow}` : `${dom}, if it is ${dow.replace(/^on /, 'a ')}`);
    else if (dom || dow) parts.push(dom || dow);
  }
  if (!s.month.all) parts.push(`in ${joinWords(s.month.items.map((i) => itemWords(i, 'month', (v) => MONTH_NAMES[v - 1])))}`);
  return parts.join(', ');
}

// Things about a schedule that surprise people.
export function lint(s) {
  const out = [];
  if (!s.day.star && !s.weekday.star) out.push({ kind: 'either', text: 'Day of month and day of week are both set, so cron runs on days that match either one, not only on days that match both.' });
  else if (!s.day.all && !s.weekday.all) out.push({ kind: 'both', text: `Day of month starts with "*"${s.day.text === '*' ? '' : ` (${s.day.text})`} and so does day of week, so cron runs only on days that match both.` });
  for (const [f, size, unit, cycle] of [[s.minute, 60, 'minute', 'hour'], [s.hour, 24, 'hour', 'day']]) {
    const step = onlyStep(f);
    if (step && size % step) {
      const gap = size - f.values.at(-1);
      out.push({ kind: 'uneven', text: `${f.text} starts again from 0 every ${cycle}, so the gaps are ${step} ${unit}s except the last one, which is ${gap} ${unit}${gap === 1 ? '' : 's'}.` });
    }
  }
  const dayStep = onlyStep(s.day);
  if (dayStep) out.push({ kind: 'uneven', text: `${s.day.text} counts from day 1 of each month, so the gap across the end of a month is usually not ${dayStep} days.` });
  if (s.weekday.star && s.weekday.all) {
    const longest = { 2: 29, 4: 30, 6: 30, 9: 30, 11: 30 };
    const missed = s.month.values.filter((m) => longest[m] && s.day.values.every((d) => d > longest[m]));
    if (s.month.values.every((m) => m === 2) && s.day.values.every((d) => d === 29)) out.push({ kind: 'rare', text: 'Runs only in leap years, on 29 February.' });
    else if (missed.length && missed.length < s.month.values.length) out.push({ kind: 'rare', text: `Skips ${joinWords(missed.map((m) => MONTH_NAMES[m - 1]))}, which ${missed.length === 1 ? 'has' : 'have'} no day ${joinWords(s.day.values.filter((d) => d > 28).map(String))}.` });
  }
  return out;
}
