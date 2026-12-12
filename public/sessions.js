'use strict';
/* Session bar: UTC and Singapore clocks, and the Sydney / Tokyo / London / New York trading sessions
   with their hours in UTC and SGT. Session hours are set in each city's own time, so they follow
   summer time (London and New York move by an hour; Sydney too). Forex is closed from Friday 17:00
   to Sunday 17:00 New York time. */

const SESSIONS = [
  { name: 'Sydney', tz: 'Australia/Sydney', open: 7, close: 16 },
  { name: 'Tokyo', tz: 'Asia/Tokyo', open: 9, close: 18 },
  { name: 'London', tz: 'Europe/London', open: 8, close: 17 },
  { name: 'New York', tz: 'America/New_York', open: 8, close: 17 },
];
const SGT = 'Asia/Singapore';
const HOUR = 3600e3, DAY = 24 * HOUR;

// Parts of instant `t` (ms) as shown on a clock in time zone `tz`.
function zoneParts(t, tz) {
  const p = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }).formatToParts(t)) p[type] = value;
  return { y: +p.year, m: +p.month - 1, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
const zoneOffset = (t, tz) => { const p = zoneParts(t, tz); return Date.UTC(p.y, p.m, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000; };
// The instant when clocks in `tz` show y-m-d h:mi.
function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m, d, h, mi);
  let t = guess - zoneOffset(guess, tz);
  t = guess - zoneOffset(t, tz); // second pass settles summer-time changeover days
  return t;
}

// Forex weekend: Friday 17:00 to Sunday 17:00 New York time.
function isWeekend(t) {
  const p = zoneParts(t, 'America/New_York');
  return (p.wd === 5 && p.h >= 17) || p.wd === 6 || (p.wd === 0 && p.h < 17);
}
function marketReopen(t) { // next Sunday 17:00 New York at or after t
  const p = zoneParts(t, 'America/New_York');
  const base = Date.UTC(p.y, p.m, p.d);
  for (let k = 0; k < 8; k++) {
    const day = new Date(base + k * DAY);
    if (day.getUTCDay() !== 0) continue;
    const r = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 17, 0, 'America/New_York');
    if (r >= t) return r;
  }
  return null;
}

// The current or next run of a session, trimmed to when the market is actually open.
function sessionState(s, now) {
  const p = zoneParts(now, s.tz);
  const base = Date.UTC(p.y, p.m, p.d);
  const runs = [];
  for (let k = -1; k <= 7; k++) {
    const day = new Date(base + k * DAY);
    let open = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), s.open, 0, s.tz);
    const close = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), s.close, 0, s.tz);
    if (isWeekend(open)) { const r = marketReopen(open); if (!r || r >= close) continue; open = r; }
    if (isWeekend(close - 1)) continue;
    runs.push({ open, close });
  }
  const cur = runs.find(r => r.open <= now && now < r.close);
  if (cur) return { ...cur, isOpen: true, left: cur.close - now };
  const next = runs.find(r => r.open > now);
  return { ...next, isOpen: false, until: next.open - now };
}

const hhmm = (t, tz) => { const p = zoneParts(t, tz); return String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0'); };
const span = ms => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return m + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  return Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h';
};

function renderSessions() {
  const bar = document.getElementById('sessions');
  if (!bar) return;
  const now = Date.now();
  const states = SESSIONS.map(s => ({ s, st: sessionState(s, now) }));
  const open = states.filter(x => x.st.isOpen).map(x => x.s.name);
  const weekend = isWeekend(now);
  const sgt = zoneParts(now, SGT);
  const clock = (t, tz) => { const p = zoneParts(t, tz); return [p.h, p.mi, p.s].map(v => String(v).padStart(2, '0')).join(':'); };
  bar.innerHTML = `
    <div class="ses-clock"><span>UTC <b>${clock(now, 'UTC')}</b></span><span>SGT <b>${clock(now, SGT)}</b> <small>${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][sgt.wd]}</small></span></div>
    ${weekend ? `<div class="ses-note"><span>Weekend — forex reopens in <b>${span(marketReopen(now) - now)}</b> (${hhmm(marketReopen(now), SGT)} SGT)</span></div>`
      : open.includes('London') && open.includes('New York') ? '<div class="ses-note hot"><span>London–New York overlap</span></div>' : ''}
    ${states.map(({ s, st }) => `
      <div class="ses ${st.isOpen ? 'open' : ''}" title="${s.name}: ${String(s.open).padStart(2, '0')}:00–${s.close}:00 local time">
        <div class="ses-top"><b>${s.name}</b><span class="ses-state">${st.isOpen ? '● Open · ' + span(st.left) + ' left' : 'Opens in ' + span(st.until)}</span></div>
        <div class="ses-hours"><span>${hhmm(st.open, 'UTC')}–${hhmm(st.close, 'UTC')} UTC</span><span>${hhmm(st.open, SGT)}–${hhmm(st.close, SGT)} SGT</span></div>
      </div>`).join('')}`;
}

renderSessions();
setInterval(renderSessions, 1000);
