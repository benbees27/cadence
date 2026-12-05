# cadence

Type a cron expression and read it in plain English, then see exactly when it runs, in any time zone, with daylight saving taken into account.

**Live:** https://benbees27.github.io/cadence/

No build step, no dependencies, nothing sent anywhere.

## What it shows

- **The sentence**: `*/15 9-17 * * 1-5` reads *"Every 15 minutes from 09:00 to 17:59, on Monday through Friday."*
- **The five fields**, each with the values it expands to. A wrong field is marked, with an error that says what's wrong and how to fix it: a backwards range, a 6-field Quartz expression, `?`, a step of 0, and so on.
- **Notes on the surprises**:
  - set both day of month and day of week and cron runs on days matching *either*;
  - `*/7` minutes leaves a 4-minute gap at the top of every hour;
  - `0 0 31 * *` skips five months;
  - `0 0 29 2 *` runs only in leap years.
- **The next 12 runs** in the time zone you pick (yours by default), with each run's UTC offset and how far away it is.
- **What the clock changes do** in the next year: which runs a spring-forward gap skips, and which run twice when the clocks fall back.
- **A twelve-month calendar** of the days it runs.

The expression and time zone are kept in the address, so a link shows the same schedule.

## The rules

cadence follows Vixie cron, the cron on most Linux systems (cronie, Debian's cron, and what `crontab -e` usually means):

- five fields: minute, hour, day of month, month, day of week;
- `*`, lists `1,15`, ranges `9-17`, steps `*/15`, `9-17/2`, and `5/20` (from 5 to the end, every 20th);
- `jan`–`dec` and `sun`–`sat`, in any case; 0 and 7 are both Sunday;
- `@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight`, `@hourly` (`@reboot` is explained, since it has no schedule);
- if the day-of-month or day-of-week field starts with `*`, a day must match both fields; if neither does, a day matching either one runs. So `0 9 */2 * 1` runs only on odd-numbered Mondays, while `0 9 1,15 * 1` runs on the 1st, the 15th, and every Monday.

cadence reads times as wall-clock times in the chosen zone, as cron does:
- On a spring-forward day, a time that doesn't exist doesn't run.
- On a fall-back day, a time that happens twice runs twice, once at each UTC offset, and both are listed.

Real cron daemons differ here. Vixie cron runs skipped jobs late and repeated jobs once, but only for clock changes of under three hours, and only for jobs that aren't `*`. cadence shows what the clock literally does, and the note under the runs says which times are affected.

## Running it locally

```
npm start
```

serves it on http://127.0.0.1:8813 (needs Python 3; any static server works).

## Tests

```
npm test
```

The main test steps through real time one minute at a time. It reads the wall clock with `Intl`, checks each minute against a separate copy of cron's rules, and compares the runs it finds with what `src/cron.js` predicts. It covers:
- ten hand-picked schedules placed across clock changes in New York, London, Berlin, Lord Howe Island (a half-hour change) and Kolkata, plus the either/both day rule;
- 120 random expressions in six time zones, 631 runs in all.

Other tests cover parsing, every error message, the English for sixteen expressions, the notes, and the clock-change report.

## Limits

- Only the five-field Vixie format. Quartz and Spring (seconds, `?`, `L`, `W`, `#`) and the sixth user-name field of `/etc/crontab` are recognised and explained, not run.
- The calendar marks days whose date matches. A day whose only run falls in a spring-forward gap is still marked; the clock-change note above the calendar points it out.
- Time zone rules come from your browser's copy of the IANA database.

## Licence

MIT
