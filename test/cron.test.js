import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, nextRuns, describe, lint, dstChanges, CronError } from '../src/cron.js';

// ---------- an independent oracle: step through real time one minute at a time ----------
const fmt = new Map();
function wallAt(zone, t) {
  let f = fmt.get(zone);
  if (!f) fmt.set(zone, (f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })));
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
  return { mi: +p.minute, h: +p.hour % 24, d: +p.day, mo: +p.month, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
// Vixie's rule, written out separately from the code under test
function oracleMatch(s, w) {
  if (!s.minute.set.has(w.mi) || !s.hour.set.has(w.h) || !s.month.set.has(w.mo)) return false;
  const dom = s.day.set.has(w.d), dow = s.weekday.set.has(w.wd);
  const domStar = s.day.text[0] === '*', dowStar = s.weekday.text[0] === '*';
  return domStar || dowStar ? dom && dow : dom || dow;
}
function bruteRuns(s, from, zone, count, limitMinutes) {
  const out = [];
  for (let t = Math.ceil(from / 60000) * 60000, i = 0; i < limitMinutes && out.length < count; t += 60000, i++) if (oracleMatch(s, wallAt(zone, t))) out.push(t);
  return out;
}

// a small seeded generator for random expressions
function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function randomField(r, lo, hi, names) {
  const n = (a = lo, b = hi) => a + Math.floor(r() * (b - a + 1));
  const kind = r();
  if (kind < 0.3) return '*';
  if (kind < 0.42) return `*/${n(2, Math.max(2, Math.floor((hi - lo) / 2)))}`;
  if (kind < 0.6) return String(n());
  if (kind < 0.72) { const a = n(), b = n(a, hi); return `${a}-${b}`; }
  if (kind < 0.8) { const a = n(), b = n(a, hi); return `${a}-${b}/${n(2, 4)}`; }
  if (kind < 0.86 && names) return names[n() - lo];
  return [...new Set([n(), n(), n()])].join(',');
}
function randomExpr(r) {
  return [
    randomField(r, 0, 59),
    r() < 0.5 ? '*' : randomField(r, 0, 23),
    r() < 0.6 ? '*' : randomField(r, 1, 28),
    r() < 0.8 ? '*' : randomField(r, 1, 12, ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']),
    r() < 0.6 ? '*' : randomField(r, 0, 7, ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
  ].join(' ');
}

test('next runs match minute-by-minute stepping, in UTC and across clock changes', () => {
  const cases = [
    // [expression, zone, start]: starts placed just before clock changes
    ['*/15 * * * *', 'America/New_York', '2026-03-08T05:00:00Z'], // spring forward: 02:00-02:59 never happens
    ['30 2 * * *', 'America/New_York', '2026-03-07T00:00:00Z'], // the 02:30 run is skipped on 8 March
    ['30 1 * * *', 'America/New_York', '2026-10-31T00:00:00Z'], // 01:30 happens twice on 1 November
    ['*/20 1-2 * * *', 'Europe/London', '2026-10-24T22:00:00Z'],
    ['0 * * * *', 'Australia/Lord_Howe', '2026-04-04T12:00:00Z'], // a half-hour change
    ['45 2 * * 0', 'Europe/Berlin', '2026-03-28T00:00:00Z'],
    ['0 0 * * *', 'Asia/Kolkata', '2026-01-01T00:00:00Z'], // no DST, +05:30
    ['59 23 31 12 *', 'UTC', '2026-12-30T00:00:00Z'],
    ['0 9 1,15 * 1', 'UTC', '2026-01-01T00:00:00Z'], // either rule
    ['0 9 */2 * 1', 'UTC', '2026-01-01T00:00:00Z'], // both rule ("*" first)
  ];
  for (const [expr, zone, start] of cases) {
    const s = parse(expr), from = Date.parse(start);
    const want = bruteRuns(s, from, zone, 12, 60 * 24 * 120);
    const got = nextRuns(s, { from, zone, count: 12 }).map((r) => r.at);
    assert.ok(want.length > 0, expr);
    assert.deepEqual(got.slice(0, want.length), want, `${expr} in ${zone}`); // rare schedules outrun the oracle's window
  }
  // random expressions, random zones
  const r = rng(7), zones = ['UTC', 'America/New_York', 'Europe/London', 'Australia/Sydney', 'America/Sao_Paulo', 'Asia/Tokyo'];
  let checked = 0;
  for (let i = 0; i < 120; i++) {
    const expr = randomExpr(r), zone = zones[i % zones.length];
    const from = Date.UTC(2026, Math.floor(r() * 12), 1 + Math.floor(r() * 28), Math.floor(r() * 24), Math.floor(r() * 60));
    const s = parse(expr);
    const want = bruteRuns(s, from, zone, 6, 60 * 24 * 40);
    const got = nextRuns(s, { from, zone, count: 6 }).map((x) => x.at);
    if (want.length < 6) assert.deepEqual(got.slice(0, want.length), want, `${expr} in ${zone}`); // the oracle's window ran out
    else assert.deepEqual(got, want, `${expr} in ${zone}`);
    checked += want.length;
  }
  console.log(`checked ${checked} random runs against minute stepping`);
});

test('repeated wall times are flagged, and a schedule that never runs returns nothing', () => {
  const runs = nextRuns(parse('30 1 * * *'), { from: Date.parse('2026-11-01T04:00:00Z'), zone: 'America/New_York', count: 3 });
  assert.deepEqual(runs.map((x) => x.repeat), [1, 2, 0]);
  assert.equal(runs[1].at - runs[0].at, 3600000);
  assert.deepEqual(nextRuns(parse('0 0 30 2 *'), { from: Date.parse('2026-01-01T00:00:00Z') }), []);
  const leap = nextRuns(parse('0 0 29 2 *'), { from: Date.parse('2026-01-01T00:00:00Z'), count: 2 });
  assert.deepEqual(leap.map((x) => new Date(x.at).toISOString().slice(0, 10)), ['2028-02-29', '2032-02-29']);
});

test('parsing: names, 7 as Sunday, steps from a start, macros', () => {
  const s = parse('5/20 9-17/4 * JAN-mar,dec sun,7,Fri');
  assert.deepEqual(s.minute.values, [5, 25, 45]);
  assert.deepEqual(s.hour.values, [9, 13, 17]);
  assert.deepEqual(s.month.values, [1, 2, 3, 12]);
  assert.deepEqual(s.weekday.values, [0, 5]);
  assert.equal(parse('@weekly').expanded, '0 0 * * 0');
  assert.equal(parse('0-7 * * * 0-7').weekday.all, true);
  assert.equal(parse('* * * * 1-7').weekday.values.length, 7);
});

test('helpful errors', () => {
  const err = (expr, re, field) => {
    assert.throws(() => parse(expr), (e) => e instanceof CronError && re.test(e.message) && (field == null || e.field === field), expr);
  };
  err('', /Type a cron/);
  err('* * * *', /needs 5 fields.*has 4/);
  err('0 * * * * *', /seconds come first/);
  err('60 * * * *', /Minute must be 0 to 59; got 60/, 0);
  err('* 22-2 * * *', /runs backwards/, 1);
  err('* * 0 * *', /Day of month must be 1 to 31/, 2);
  err('* * * foo *', /"foo" is not a month number or name/, 3);
  err('* * * * 8', /0 and 7 are both Sunday/, 4);
  err('*/0 * * * *', /never moves/, 0);
  err('1,,2 * * * *', /empty list item/, 0);
  err('0 0 ? * MON', /"\?" is not a valid day of month/, 2);
  err('@reboot', /no schedule/);
  err('@sometimes', /not a cron macro/);
});

test('descriptions', () => {
  const cases = {
    '* * * * *': 'Every minute',
    '30 9 * * 1-5': 'At 09:30, on Monday through Friday',
    '*/15 9-17 * * 1-5': 'Every 15 minutes from 09:00 to 17:59, on Monday through Friday',
    '0 * * * *': 'At the start of every hour',
    '15 * * * *': 'At 15 minutes past every hour',
    '0 0 1 * *': 'At 00:00, on day 1 of the month',
    '0 0 1,15 * 5': 'At 00:00, on day 1 and 15 of the month or on Friday',
    '0 9 */2 * 1': 'At 09:00, on every 2nd day of the month, if it is a Monday',
    '0,30 */2 * * *': 'At minutes 0 and 30 past every 2nd hour',
    '23 0-20/2 * * *': 'At minute 23 past every 2nd hour from 0 through 20',
    '*/10 9,17 * * *': 'Every 10 minutes during hour 9 and hour 17',
    '5 0 * 8 *': 'At 00:05, in August',
    '0 12 * jan,jul *': 'At 12:00, in January and July',
    '0 0 1-31 * 1': 'At 00:00',
    '0 0,12 * * *': 'At 00:00 and 12:00',
    '@hourly': 'At the start of every hour',
  };
  for (const [expr, want] of Object.entries(cases)) assert.equal(describe(parse(expr)), want, expr);
});

test('lint notes and clock-change notes', () => {
  const kinds = (e) => lint(parse(e)).map((x) => x.kind);
  assert.deepEqual(kinds('0 0 1 * 1'), ['either']);
  assert.deepEqual(kinds('0 0 */2 * 1'), ['both', 'uneven']);
  assert.deepEqual(kinds('*/7 * * * *'), ['uneven']);
  assert.match(lint(parse('*/7 * * * *'))[0].text, /last one, which is 4 minutes/);
  assert.match(lint(parse('0 0 31 * *'))[0].text, /Skips February, April, June, September and November/);
  assert.match(lint(parse('0 0 29 2 *'))[0].text, /leap years/);
  assert.deepEqual(kinds('0 9 * * 1-5'), []);

  const changes = dstChanges(parse('30 2 * * *'), 'America/New_York', Date.parse('2026-01-01T00:00:00Z'), 365);
  assert.deepEqual(changes.map((c) => [c.kind, c.minutes, c.times.length]), [['skipped', 60, 1], ['twice', 60, 0]]);
  assert.equal(new Date(changes[0].at).toISOString(), '2026-03-08T07:00:00.000Z');
  const ny = dstChanges(parse('*/30 1 * * *'), 'America/New_York', Date.parse('2026-06-01T00:00:00Z'), 200);
  assert.deepEqual(ny[0].times.map((w) => `${w.h}:${w.mi}`), ['1:0', '1:30']);
});
