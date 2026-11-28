'use strict';
/* Goldbook front end: plain JS, hash routes, no build step. */

const view = document.getElementById('view');
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}

// ---------- formatting (all times are broker time, stored as if UTC) ----------
const fmtMoney = n => n == null ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtTime = t => t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '—';
const fmtDay = t => new Date(t * 1000).toISOString().slice(0, 10);
const toInput = t => t ? new Date(t * 1000).toISOString().slice(0, 16) : '';
const fromInput = s => s ? Math.floor(Date.parse(s + ':00Z') / 1000) : null;
const fmtR = r => r == null ? '—' : (r > 0 ? '+' : '') + r.toFixed(2) + 'R';
const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
const cls = n => n > 0 ? 'pos' : n < 0 ? 'neg' : '';
const fmtDur = s => { if (s == null || s < 0) return '—'; const m = Math.round(s / 60); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h'; };
const sourceLabel = t => ({ mt4: 'MT4 sync', 'mt4-statement': 'MT4 statement', manual: 'Manual' }[t.source] || t.source) + (t.ticket ? ` · #${t.ticket}` : '');

function toast(msg, bad) {
  const el = $('#toast');
  el.textContent = msg; el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.className = ''), 3200);
}

let settingsCache;
const getSettings = async (force) => (settingsCache = !settingsCache || force ? await api('/settings') : settingsCache);

function tvSymbol(symbol, st) {
  for (const line of (st.symbolMap || '').split('\n')) {
    const [from, to] = line.split('=').map(s => s && s.trim());
    if (from && to && from.toUpperCase() === String(symbol).toUpperCase()) return to;
  }
  const base = String(symbol).replace(/[^A-Za-z0-9].*$/, '').replace(/[a-z]+$/, '').toUpperCase();
  return st.tvPrefix ? `${st.tvPrefix}:${base}` : base;
}

// ---------- router ----------
let cleanups = [];
const onLeave = fn => cleanups.push(fn);
const routes = [
  [/^#?\/?$/, dashboard, 'dash'],
  [/^#\/trades(?:\?(.*))?$/, tradesList, 'trades'],
  [/^#\/trade\/(\w+)$/, tradeDetail, 'trades'],
  [/^#\/new$/, newTrade, 'new'],
  [/^#\/settings$/, settingsView, 'settings'],
];
async function route() {
  cleanups.forEach(fn => fn()); cleanups = [];
  const hash = location.hash || '#/';
  const [re, fn, nav] = routes.find(([re]) => re.test(hash)) || routes[0];
  $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === nav));
  view.innerHTML = '<p class="muted pad">Loading…</p>';
  try { await fn(...(hash.match(re) || []).slice(1)); window.scrollTo(0, 0); }
  catch (e) { view.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; }
}
window.addEventListener('hashchange', route);
document.addEventListener('click', e => {
  const row = e.target.closest('[data-href]');
  if (row && !e.target.closest('a,button,input')) location.hash = row.dataset.href;
  const img = e.target.closest('img[data-full]');
  if (img) { const lb = $('#lightbox'); $('img', lb).src = img.dataset.full; lb.hidden = false; }
});
$('#lightbox').addEventListener('click', e => (e.currentTarget.hidden = true));
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#lightbox').hidden = true; });

// ---------- stats ----------
function computeStats(closed) {
  const wins = closed.filter(t => t.netProfit > 0), losses = closed.filter(t => t.netProfit < 0);
  const sum = a => a.reduce((s, t) => s + t.netProfit, 0);
  const gw = sum(wins), gl = Math.abs(sum(losses)), net = gw - gl;
  const withR = closed.filter(t => t.rMultiple != null);
  return {
    count: closed.length, net, wins: wins.length, losses: losses.length,
    winRate: closed.length ? wins.length / closed.length : null,
    pf: gl ? gw / gl : gw ? Infinity : null,
    avgWin: wins.length ? gw / wins.length : null,
    avgLoss: losses.length ? -gl / losses.length : null,
    expectancy: closed.length ? net / closed.length : null,
    avgR: withR.length ? withR.reduce((s, t) => s + t.rMultiple, 0) / withR.length : null,
    best: closed.length ? Math.max(...closed.map(t => t.netProfit)) : null,
    worst: closed.length ? Math.min(...closed.map(t => t.netProfit)) : null,
  };
}
const kpi = (label, value, c = '') => `<div class="kpi"><span>${label}</span><b class="${c}">${value}</b></div>`;

function equitySvg(closed) {
  if (closed.length < 2) return '<p class="muted">The curve appears after 2 closed trades.</p>';
  let eq = 0;
  const pts = [0, ...closed.map(t => (eq += t.netProfit))];
  const W = 600, H = 200, P = 6, min = Math.min(...pts), max = Math.max(...pts), span = max - min || 1;
  const x = i => P + ((W - 2 * P) * i) / (pts.length - 1), y = v => P + (H - 2 * P) * (1 - (v - min) / span);
  const line = pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const c = cls(pts.at(-1)) || 'pos';
  return `<svg class="equity" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}" class="zero"/>
    <polygon points="${x(0)},${y(0)} ${line} ${x(pts.length - 1)},${y(0)}" class="area ${c}"/>
    <polyline points="${line}" class="ln ${c}"/></svg>
    <div class="equity-axis muted"><span>low ${fmtMoney(min)}</span><span>high ${fmtMoney(max)}</span></div>`;
}

function groupTable(closed, key, label) {
  const groups = new Map();
  for (const t of closed) { const k = t[key] || '(none)'; groups.set(k, [...(groups.get(k) || []), t]); }
  if (!groups.size) return '<p class="muted">Nothing yet.</p>';
  const rows = [...groups].map(([k, ts]) => ({ k, ...computeStats(ts) })).sort((a, b) => b.net - a.net);
  return `<table class="tbl"><thead><tr><th>${label}</th><th>Trades</th><th>Win rate</th><th class="r">Net</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.k)}</td><td>${r.count}</td><td>${pct(r.winRate)}</td><td class="r ${cls(r.net)}">${fmtMoney(r.net)}</td></tr>`).join('')}</tbody></table>`;
}

function tradeTable(trades) {
  if (!trades.length) return '<p class="muted">No trades match.</p>';
  return `<div class="tbl-wrap"><table class="tbl trades"><thead><tr><th>Closed</th><th>Symbol</th><th>Side</th><th>Lots</th><th>Entry</th><th>Exit</th><th class="r">R</th><th class="r">Net P/L</th><th>Setup</th><th></th></tr></thead><tbody>
  ${trades.map(t => `<tr data-href="#/trade/${t.id}">
    <td>${t.status === 'open' ? '<span class="badge open">OPEN</span>' : fmtTime(t.closeTime)}</td>
    <td><b>${esc(t.symbol)}</b></td><td><span class="badge ${t.side}">${t.side.toUpperCase()}</span></td>
    <td>${t.lots ?? '—'}</td><td>${t.openPrice ?? '—'}</td><td>${t.closePrice ?? '—'}</td>
    <td class="r ${cls(t.rMultiple)}">${fmtR(t.rMultiple)}</td>
    <td class="r ${cls(t.netProfit)}"><b>${fmtMoney(t.netProfit)}</b></td>
    <td>${esc(t.setup)}${t.tags?.length ? ` <span class="muted">${t.tags.map(esc).join(', ')}</span>` : ''}</td>
    <td class="icons">${t.hasBars ? '<span title="Replay available">▶</span>' : ''}${t.images.length ? `<span title="${t.images.length} picture(s)">▣ ${t.images.length}</span>` : ''}${t.notes ? '<span title="Has notes">✎</span>' : ''}</td>
  </tr>`).join('')}</tbody></table></div>`;
}

// ---------- dashboard ----------
let calMonth = null;
async function dashboard() {
  const [trades, st] = await Promise.all([api('/trades'), getSettings(true)]);
  if (!trades.length) {
    view.innerHTML = `<div class="card hero"><h1>Welcome to Goldbook</h1>
      <p>Your trades will appear here automatically once MetaTrader 4 is connected.</p>
      <p><a class="btn primary" href="#/settings">Connect MetaTrader 4 & TradingView</a> <a class="btn" href="#/new">Add a trade by hand</a></p></div>`;
    return;
  }
  const closed = trades.filter(t => t.status === 'closed' && t.netProfit != null).sort((a, b) => a.closeTime - b.closeTime);
  const open = trades.filter(t => t.status === 'open');
  const s = computeStats(closed);
  view.innerHTML = `
    <div class="page-head"><h1>Dashboard</h1><a class="btn" href="#/trades">All trades →</a></div>
    <section class="kpis">
      ${kpi('Net P/L', fmtMoney(s.net), cls(s.net))}${kpi('Closed trades', `${s.count} <small>${s.wins}W / ${s.losses}L</small>`)}
      ${kpi('Win rate', pct(s.winRate))}${kpi('Profit factor', s.pf == null ? '—' : s.pf === Infinity ? '∞' : s.pf.toFixed(2))}
      ${kpi('Avg win', fmtMoney(s.avgWin), 'pos')}${kpi('Avg loss', fmtMoney(s.avgLoss), 'neg')}
      ${kpi('Expectancy / trade', fmtMoney(s.expectancy), cls(s.expectancy))}${kpi('Avg R', fmtR(s.avgR), cls(s.avgR))}
    </section>
    <section class="card" id="goal"></section>
    ${open.length ? `<section class="card"><h2>Open now</h2>${tradeTable(open)}</section>` : ''}
    <section class="grid2">
      <div class="card"><h2>Equity curve</h2>${equitySvg(closed)}</div>
      <div class="card" id="cal"></div>
    </section>
    <section class="grid2">
      <div class="card"><h2>By symbol</h2>${groupTable(closed, 'symbol', 'Symbol')}</div>
      <div class="card"><h2>By setup</h2>${groupTable(closed, 'setup', 'Setup')}</div>
    </section>
    <section class="card"><h2>Recent trades</h2>${tradeTable(trades.slice(0, 8))}</section>`;
  if (!calMonth) { const last = closed.at(-1); const d = new Date((last ? last.closeTime : Date.now() / 1000) * 1000); calMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
  renderCalendar(closed, st);
  renderGoal(trades, st);
  // Keep the profit/loss point card live while MT4 syncs in the background.
  const timer = setInterval(async () => {
    try { renderGoal(await api('/trades'), settingsCache); } catch { /* server briefly away */ }
  }, 20000);
  onLeave(() => clearInterval(timer));
}

// ---------- profit point / loss point ----------
const PERIOD_NAME = { day: 'Today', week: 'This week', month: 'This month' };
const brokerNow = st => Math.floor(Date.now() / 1000) + (st.brokerGmtOffset ?? -new Date().getTimezoneOffset() * 60);
/** Start of the day/week/month (broker time) containing t. Weeks start Monday. */
function periodStart(t, period) {
  const d = new Date(t * 1000), y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  if (period === 'month') return Date.UTC(y, m, 1) / 1000;
  if (period === 'week') return Date.UTC(y, m, day - (d.getUTCDay() + 6) % 7) / 1000;
  return Date.UTC(y, m, day) / 1000;
}
function goalState(net, st) {
  if (st.profitTarget && net >= st.profitTarget) return 'target';
  if (st.lossLimit && net <= -st.lossLimit) return 'limit';
  return null;
}

function renderGoal(trades, st) {
  const el = $('#goal');
  if (!el) return;
  const period = st.goalPeriod || 'day';
  const set = st.profitTarget || st.lossLimit;
  const from = periodStart(brokerNow(st), period);
  const done = trades.filter(t => t.status === 'closed' && t.netProfit != null && t.closeTime >= from);
  const realized = done.reduce((a, t) => a + t.netProfit, 0);
  const floating = trades.filter(t => t.status === 'open').reduce((a, t) => a + (t.netProfit || 0), 0);
  const total = realized + floating;
  const state = goalState(total, st);
  const editing = el.dataset.editing === '1' || !set;

  // Bar: loss point on the left, 0 in the middle-ish, profit point on the right.
  const lo = -(st.lossLimit || Math.max(Math.abs(total), st.profitTarget || 1));
  const hi = st.profitTarget || Math.max(Math.abs(total), st.lossLimit || 1);
  const at = v => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  const zero = at(0), now = at(total);
  const left = (amount, point) => point ? (amount >= point ? 'reached' : fmtMoney(point - amount).replace('+', '') + ' to go') : 'not set';

  el.className = 'card goal' + (state ? ' ' + state : '');
  el.innerHTML = `
    <div class="card-head"><h2>Profit & loss points · ${PERIOD_NAME[period]}</h2>
      ${set ? `<button class="btn sm" id="goal-edit">${editing ? 'Close' : 'Edit'}</button>` : ''}</div>
    ${set ? `
      ${state === 'target' ? '<p class="goal-msg pos"><b>Profit point reached.</b> Lock it in — you planned to stop here.</p>' : ''}
      ${state === 'limit' ? '<p class="goal-msg neg"><b>Loss point reached.</b> Stop trading for ' + (period === 'day' ? 'today' : 'this ' + period) + ' and protect your account.</p>' : ''}
      <div class="goal-nums">
        <div><span>Loss point</span><b class="neg">${st.lossLimit ? fmtMoney(-st.lossLimit) : '—'}</b><small class="muted">${left(-total, st.lossLimit)}</small></div>
        <div class="mid"><span>${PERIOD_NAME[period]} P/L</span><b class="${cls(total)}">${fmtMoney(total)}</b>
          <small class="muted">${fmtMoney(realized)} closed${floating ? ` · ${fmtMoney(floating)} open` : ''}</small></div>
        <div class="r"><span>Profit point</span><b class="pos">${st.profitTarget ? fmtMoney(st.profitTarget) : '—'}</b><small class="muted">${left(total, st.profitTarget)}</small></div>
      </div>
      <div class="goal-bar" role="img" aria-label="P/L ${fmtMoney(total)} between loss point and profit point">
        <div class="fill ${total < 0 ? 'neg' : 'pos'}" style="left:${Math.min(zero, now)}%;width:${Math.abs(now - zero)}%"></div>
        <div class="zero" style="left:${zero}%"></div><div class="marker" style="left:${now}%"></div>
      </div>` : '<p class="muted">Set the profit you want to stop at and the most you are willing to lose. Goldbook tracks your P/L against them and tells you when to stop.</p>'}
    ${editing ? `
      <form id="goal-form" class="goal-form">
        <label>Profit point<input name="profitTarget" type="number" min="0" step="any" value="${st.profitTarget ?? ''}" placeholder="e.g. 300"></label>
        <label>Loss point<input name="lossLimit" type="number" min="0" step="any" value="${st.lossLimit ?? ''}" placeholder="e.g. 150"></label>
        <label>Per<select name="goalPeriod">${Object.keys(PERIOD_NAME).map(p => `<option value="${p}" ${p === period ? 'selected' : ''}>${{ day: 'Day', week: 'Week', month: 'Month' }[p]}</option>`).join('')}</select></label>
        <button class="btn primary">Save</button>
      </form>
      <p class="muted"><small>Amounts in account currency, after commission and swap. Includes open trades' floating P/L. Leave a box empty to switch that point off.</small></p>` : ''}`;

  $('#goal-edit', el)?.addEventListener('click', () => { el.dataset.editing = editing ? '' : '1'; renderGoal(trades, st); });
  $('#goal-form', el)?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/settings', { method: 'PUT', body: readForm(e.target) });
      const fresh = await getSettings(true);
      el.dataset.editing = '';
      renderGoal(trades, fresh);
      renderCalendar(trades.filter(t => t.status === 'closed' && t.netProfit != null), fresh);
      toast('Profit & loss points saved');
    } catch (err) { toast(err.message, true); }
  });
}

function renderCalendar(closed, st = {}) {
  const el = $('#cal');
  const daily = new Map();
  for (const t of closed) { const k = fmtDay(t.closeTime); const d = daily.get(k) || { net: 0, n: 0 }; d.net += t.netProfit; d.n++; daily.set(k, d); }
  const first = new Date(calMonth), y = first.getUTCFullYear(), m = first.getUTCMonth();
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const hit = net => ((st.goalPeriod || 'day') === 'day' ? goalState(net, st) : null);
  let monthNet = 0, cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="day empty"></div>';
  for (let d = 1; d <= days; d++) {
    const key = new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10), v = daily.get(key);
    if (v) monthNet += v.net;
    cells += v
      ? `<div class="day has ${cls(v.net)}" data-href="#/trades?day=${key}" title="${v.n} trade(s)${hit(v.net) ? ' · ' + (hit(v.net) === 'target' ? 'profit point reached' : 'loss point hit') : ''}"><span>${d}${hit(v.net) ? `<i class="hit ${hit(v.net)}">${hit(v.net) === 'target' ? '✓' : '✕'}</i>` : ''}</span><b>${fmtMoney(v.net)}</b><small>${v.n} tr</small></div>`
      : `<div class="day"><span>${d}</span></div>`;
  }
  el.innerHTML = `<div class="card-head"><h2>${first.toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })} <span class="${cls(monthNet)}">${fmtMoney(monthNet)}</span></h2>
    <div><button class="btn sm" data-m="-1">‹</button><button class="btn sm" data-m="1">›</button></div></div>
    <div class="cal"><div class="dow">Mon</div><div class="dow">Tue</div><div class="dow">Wed</div><div class="dow">Thu</div><div class="dow">Fri</div><div class="dow">Sat</div><div class="dow">Sun</div>${cells}</div>`;
  $$('[data-m]', el).forEach(b => b.onclick = () => { const d = new Date(calMonth); calMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + +b.dataset.m, 1); renderCalendar(closed, st); });
}

// ---------- trades list ----------
async function tradesList(query) {
  const params = new URLSearchParams(query || '');
  const trades = await api('/trades');
  const f = { q: '', result: 'all', from: params.get('day') || '', to: params.get('day') || '' };
  view.innerHTML = `
    <div class="page-head"><h1>Trades</h1><div><label class="btn">Import MT4 statement<input type="file" id="stmt" accept=".htm,.html" hidden></label> <a class="btn primary" href="#/new">+ New trade</a></div></div>
    <div class="card filters">
      <input id="f-q" placeholder="Search symbol, setup, tag, note…">
      <select id="f-result"><option value="all">All results</option><option value="win">Winners</option><option value="loss">Losers</option><option value="open">Open</option></select>
      <label>From <input type="date" id="f-from" value="${f.from}"></label><label>To <input type="date" id="f-to" value="${f.to}"></label>
      <span id="f-sum" class="muted"></span>
    </div>
    <div class="card" id="list"></div>`;
  const render = () => {
    const q = f.q.toLowerCase();
    const rows = trades.filter(t => {
      if (q && ![t.symbol, t.setup, t.notes, t.mistakes, t.comment, ...(t.tags || [])].join(' ').toLowerCase().includes(q)) return false;
      if (f.result === 'win' && !(t.netProfit > 0 && t.status === 'closed')) return false;
      if (f.result === 'loss' && !(t.netProfit < 0 && t.status === 'closed')) return false;
      if (f.result === 'open' && t.status !== 'open') return false;
      const day = fmtDay(t.closeTime ?? t.openTime ?? 0);
      return (!f.from || day >= f.from) && (!f.to || day <= f.to);
    });
    $('#list').innerHTML = tradeTable(rows);
    const net = rows.filter(t => t.status === 'closed').reduce((s, t) => s + (t.netProfit || 0), 0);
    $('#f-sum').innerHTML = `${rows.length} trades · <b class="${cls(net)}">${fmtMoney(net)}</b>`;
  };
  $('#f-q').oninput = e => { f.q = e.target.value; render(); };
  $('#f-result').onchange = e => { f.result = e.target.value; render(); };
  $('#f-from').onchange = e => { f.from = e.target.value; render(); };
  $('#f-to').onchange = e => { f.to = e.target.value; render(); };
  $('#stmt').onchange = e => importStatement(e.target.files[0]);
  render();
}

async function importStatement(file) {
  if (!file) return;
  try {
    const r = await api('/import/mt4-statement', { body: { html: await file.text() } });
    toast(`Imported ${r.imported} trades${r.account ? ' from account ' + r.account : ''}`);
    route();
  } catch (e) { toast(e.message, true); }
}

// ---------- trade form fields (shared by detail + new) ----------
const EMOTIONS = ['', 'Calm', 'Confident', 'Patient', 'FOMO', 'Fearful', 'Greedy', 'Revenge', 'Impatient', 'Bored', 'Tired'];
function journalFields(t, setups) {
  return `
    <label>Setup / strategy<input name="setup" list="setups" value="${esc(t.setup)}" placeholder="e.g. London breakout"></label>
    <datalist id="setups">${setups.map(s => `<option value="${esc(s)}">`).join('')}</datalist>
    <label>Tags <small class="muted">(comma separated)</small><input name="tags" value="${esc((t.tags || []).join(', '))}" placeholder="A+ setup, news, trend"></label>
    <div class="row2">
      <label>Emotion<select name="emotion">${EMOTIONS.map(e => `<option ${e === (t.emotion || '') ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
      <label>Rating<select name="rating">${['', 1, 2, 3, 4, 5].map(r => `<option value="${r}" ${String(r) === String(t.rating ?? '') ? 'selected' : ''}>${r ? '★'.repeat(r) : '—'}</option>`).join('')}</select></label>
    </div>
    <label>Mistakes / what to improve<input name="mistakes" value="${esc(t.mistakes)}" placeholder="Moved SL, entered early…"></label>
    <label>Notes<textarea name="notes" rows="7" placeholder="Why did you take it? What did you see on TradingView? How did you manage it?">${esc(t.notes)}</textarea></label>`;
}
function detailFields(t) {
  const n = (name, label, step = 'any') => `<label>${label}<input name="${name}" type="number" step="${step}" value="${t[name] ?? ''}"></label>`;
  return `
    <div class="row2">
      <label>Symbol<input name="symbol" required value="${esc(t.symbol)}" placeholder="XAUUSD"></label>
      <label>Side<select name="side"><option value="buy" ${t.side !== 'sell' ? 'selected' : ''}>Buy</option><option value="sell" ${t.side === 'sell' ? 'selected' : ''}>Sell</option></select></label>
    </div>
    <div class="row2">${n('lots', 'Lots')}<label>Status<select name="status"><option value="closed">Closed</option><option value="open" ${t.status === 'open' ? 'selected' : ''}>Open</option></select></label></div>
    <div class="row2"><label>Open time <small class="muted">(broker)</small><input name="openTime" type="datetime-local" value="${toInput(t.openTime)}"></label>
      <label>Close time<input name="closeTime" type="datetime-local" value="${toInput(t.closeTime)}"></label></div>
    <div class="row2">${n('openPrice', 'Entry price')}${n('closePrice', 'Exit price')}</div>
    <div class="row3">${n('initialSl', 'Initial SL')}${n('sl', 'Final SL')}${n('tp', 'TP')}</div>
    <div class="row3">${n('profit', 'Profit')}${n('commission', 'Commission')}${n('swap', 'Swap')}</div>`;
}
function readForm(form) {
  const o = Object.fromEntries(new FormData(form));
  if ('openTime' in o) o.openTime = fromInput(o.openTime);
  if ('closeTime' in o) o.closeTime = fromInput(o.closeTime);
  return o;
}

// ---------- trade detail ----------
async function tradeDetail(id) {
  const [t, st, all] = await Promise.all([api('/trades/' + id), getSettings(), api('/trades')]);
  const setups = [...new Set(all.map(x => x.setup).filter(Boolean))];
  const hasBars = t.bars?.data?.length > 1;
  const tvSym = tvSymbol(t.symbol, st);
  view.innerHTML = `
    <a href="#/trades" class="back">← All trades</a>
    <div class="trade-head card">
      <div>
        <h1>${esc(t.symbol)} <span class="badge ${t.side}">${t.side.toUpperCase()}</span>${t.status === 'open' ? ' <span class="badge open">OPEN</span>' : ''}</h1>
        <p class="muted">${fmtTime(t.openTime)} → ${fmtTime(t.closeTime)} · ${fmtDur(t.closeTime && t.openTime ? t.closeTime - t.openTime : null)} · ${t.lots ?? '—'} lots · ${esc(sourceLabel(t))}</p>
        <p class="muted">Entry <b>${t.openPrice ?? '—'}</b> · Exit <b>${t.closePrice ?? '—'}</b> · SL ${t.sl ?? '—'} · TP ${t.tp ?? '—'}</p>
      </div>
      <div class="big ${cls(t.netProfit)}">${fmtMoney(t.netProfit)}<small>${t.rMultiple != null ? fmtR(t.rMultiple) : ''}${t.status === 'open' ? ' floating' : ''}</small></div>
    </div>

    <section class="card">
      <div class="card-head"><h2>Replay</h2><span class="muted">${hasBars ? `${t.bars.data.length} bars${t.bars.tf ? ' · M' + t.bars.tf : ''} from MT4` : ''}</span></div>
      ${hasBars ? `
        <div id="chart" class="chart"></div>
        <div class="replay-controls">
          <button class="btn" data-rp="restart" title="Back to entry">⏮</button>
          <button class="btn primary" data-rp="play" title="Play / pause (Space)">▶ Play</button>
          <button class="btn" data-rp="step" title="Next bar (→)">Next bar ›</button>
          <select data-rp="speed" title="Speed"><option value="1">1×</option><option value="2" selected>2×</option><option value="5">5×</option><option value="10">10×</option><option value="25">25×</option></select>
          <input type="range" data-rp="seek" min="0" value="0">
          <button class="btn" data-rp="all">Show whole trade</button>
        </div>
        <div id="readout" class="readout"></div>`
      : `<div class="empty-chart"><p><b>No price bars for this trade yet.</b></p>
          <p class="muted">Trades synced by the Goldbook EA in MT4 include the candles around the trade, so you can replay them here. Statement imports and manual trades don't — add your TradingView screenshots below instead.</p></div>`}
    </section>

    <form id="tf" class="grid2">
      <section class="card"><h2>Journal</h2>${journalFields(t, setups)}</section>
      <section class="card"><h2>Trade details</h2>${detailFields(t)}
        <div class="form-actions"><button class="btn primary">Save</button></div></section>
    </form>

    <section class="card">
      <div class="card-head"><h2>Pictures</h2>
        <label class="btn">Upload<input type="file" id="up" accept="image/*" multiple hidden></label></div>
      <div class="drop" id="drop"><span>Paste a chart image (<kbd>Ctrl</kbd>+<kbd>V</kbd>), paste a TradingView snapshot link, or drop files here.</span>
        <form id="tvform" class="tv-inline"><input name="link" placeholder="https://www.tradingview.com/x/…"><button class="btn">Add snapshot</button></form></div>
      <div class="gallery" id="gallery"></div>
    </section>

    <section class="card">
      <div class="card-head"><h2>TradingView</h2><a class="btn" target="_blank" rel="noopener" href="https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSym)}">Open ${esc(tvSym)} in TradingView ↗</a></div>
      ${t.alerts.length ? `<table class="tbl"><thead><tr><th>Alert time (UTC)</th><th>Symbol</th><th>Side</th><th>Price</th><th>Message</th></tr></thead><tbody>
        ${t.alerts.map(a => `<tr><td>${fmtTime(a.receivedAt)}</td><td>${esc(a.symbol)}</td><td>${esc(a.side)}</td><td>${a.price ?? ''}</td><td>${esc(a.message)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">No TradingView alerts around this trade. Alerts sent to the Goldbook webhook show up here automatically.</p>'}
    </section>
    <p class="right"><button class="btn danger" id="del">Delete trade</button></p>`;

  // Replay
  if (hasBars) {
    const seek = $('[data-rp=seek]'), play = $('[data-rp=play]');
    seek.max = t.bars.data.length - 1;
    const rp = new TradeReplay($('#chart'), t, s => {
      seek.value = s.pos;
      play.textContent = s.playing ? '❚❚ Pause' : '▶ Play';
      const d = s.digits;
      $('#readout').innerHTML = `<span>${fmtTime(s.time)}</span>` + (s.phase === 'before'
        ? '<span class="muted">Before entry — press Play</span>'
        : `<span>${s.phase === 'in' ? 'Running' : 'Final'} P/L <b class="${cls(s.money ?? s.move)}">${s.money != null ? fmtMoney(s.money) : (s.move > 0 ? '+' : '') + s.move.toFixed(d)}</b></span>
           <span>Move <b>${(s.move > 0 ? '+' : '') + s.move.toFixed(d)}</b></span>
           ${s.r != null ? `<span>R <b class="${cls(s.r)}">${fmtR(s.r)}</b></span>` : ''}
           <span title="Max favourable excursion">MFE <b class="pos">+${s.mfe.toFixed(d)}</b></span>
           <span title="Max adverse excursion">MAE <b class="neg">${s.mae.toFixed(d)}</b></span>
           <span>${s.barsIn} bars in trade</span>`);
    });
    onLeave(() => rp.destroy());
    $('[data-rp=restart]').onclick = () => rp.restart();
    play.onclick = () => rp.toggle();
    $('[data-rp=step]').onclick = () => { rp.pause(); rp.step(); };
    $('[data-rp=all]').onclick = () => rp.showAll();
    $('[data-rp=speed]').onchange = e => rp.setSpeed(e.target.value);
    seek.oninput = () => { rp.pause(); rp.seek(+seek.value); };
    const keys = e => {
      if (e.target.closest('input,textarea,select')) return;
      if (e.code === 'Space') { e.preventDefault(); rp.toggle(); }
      if (e.key === 'ArrowRight') { rp.pause(); rp.step(); }
      if (e.key === 'ArrowLeft') { rp.pause(); rp.seek(rp.pos - 1); }
    };
    document.addEventListener('keydown', keys);
    onLeave(() => document.removeEventListener('keydown', keys));
  }

  // Save
  $('#tf').onsubmit = async e => {
    e.preventDefault();
    try { await api('/trades/' + id, { method: 'PUT', body: readForm(e.target) }); toast('Saved'); route(); }
    catch (err) { toast(err.message, true); }
  };

  // Pictures
  const renderGallery = () => {
    $('#gallery').innerHTML = t.images.length ? t.images.map(img => `
      <figure><img src="${esc(img.src)}" data-full="${esc(img.src)}" alt="${esc(img.caption)}" loading="lazy">
        <figcaption><span>${esc(img.caption || img.kind)}${img.kind === 'tradingview' && img.url ? ` · <a href="${esc(img.url)}" target="_blank" rel="noopener">open</a>` : ''}</span>
        <button class="link danger" data-delimg="${img.id}" title="Delete picture">✕</button></figcaption></figure>`).join('')
      : '<p class="muted">No pictures yet.</p>';
    $$('[data-delimg]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this picture?')) return;
      await api(`/trades/${id}/images/${b.dataset.delimg}`, { method: 'DELETE' });
      t.images = t.images.filter(i => i.id !== b.dataset.delimg); renderGallery();
    });
  };
  const addImage = async body => {
    try { const img = await api(`/trades/${id}/images`, { body }); t.images.push(img); renderGallery(); toast('Picture added'); }
    catch (e) { toast(e.message, true); }
  };
  const uploadFiles = files => [...files].filter(f => f.type.startsWith('image/')).forEach(f => {
    const r = new FileReader(); r.onload = () => addImage({ dataUrl: r.result }); r.readAsDataURL(f);
  });
  renderGallery();
  $('#up').onchange = e => uploadFiles(e.target.files);
  $('#tvform').onsubmit = e => { e.preventDefault(); const link = e.target.link.value.trim(); if (link) { addImage({ tvLink: link }); e.target.reset(); } };
  const drop = $('#drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); uploadFiles(e.dataTransfer.files); };
  const paste = e => {
    if (e.target.closest('input,textarea')) return;
    const file = [...e.clipboardData.items].find(i => i.type.startsWith('image/'))?.getAsFile();
    if (file) { e.preventDefault(); return uploadFiles([file]); }
    const text = e.clipboardData.getData('text');
    if (/tradingview\.com\/x\//.test(text)) { e.preventDefault(); addImage({ tvLink: text.trim() }); }
  };
  document.addEventListener('paste', paste);
  onLeave(() => document.removeEventListener('paste', paste));

  $('#del').onclick = async () => {
    if (!confirm('Delete this trade and its pictures? This cannot be undone.')) return;
    await api('/trades/' + id, { method: 'DELETE' });
    location.hash = '#/trades';
  };
}

// ---------- new trade ----------
async function newTrade() {
  const all = await api('/trades');
  const setups = [...new Set(all.map(x => x.setup).filter(Boolean))];
  view.innerHTML = `<div class="page-head"><h1>New trade</h1></div>
    <p class="muted">Most trades arrive from MT4 by themselves — use this for trades from other platforms. You can add pictures after saving.</p>
    <form id="nf" class="grid2">
      <section class="card"><h2>Trade details</h2>${detailFields({ side: 'buy', status: 'closed' })}</section>
      <section class="card"><h2>Journal</h2>${journalFields({}, setups)}<div class="form-actions"><button class="btn primary">Save trade</button></div></section>
    </form>`;
  $('#nf').onsubmit = async e => {
    e.preventDefault();
    try { const t = await api('/trades', { body: readForm(e.target) }); location.hash = '#/trade/' + t.id; }
    catch (err) { toast(err.message, true); }
  };
}

// ---------- settings / connect ----------
async function settingsView() {
  const [st, alerts] = await Promise.all([getSettings(true), api('/alerts')]);
  const server = `http://127.0.0.1:${st.port}`;
  const tvMsg = JSON.stringify({ key: st.apiKey, symbol: '{{ticker}}', price: '{{close}}', side: 'buy', note: 'Your alert text' }, null, 2);
  const last = st.lastMt4Sync;
  const off = st.brokerGmtOffset;
  view.innerHTML = `
    <div class="page-head"><h1>Connect</h1></div>

    <section class="card">
      <div class="card-head"><h2>MetaTrader 4 — automatic sync</h2>
        <span class="status ${last ? 'ok' : ''}">${last ? `Last sync ${fmtTime(last.at - new Date().getTimezoneOffset() * 60)} · account ${esc(last.account)} ${esc(last.broker)}` : 'Not connected yet'}</span></div>
      <p>The <b>GoldbookSync</b> Expert Advisor sends every trade you open or close — with prices, profit, commission, swap, a chart screenshot at entry and exit, and the candles needed for replay.</p>
      <ol class="steps">
        <li><a class="btn primary" href="/api/mt4/ea">Download GoldbookSync.mq4</a> <small class="muted">(already contains your key)</small></li>
        <li>In MT4: <b>File → Open Data Folder</b>, put the file in <code>MQL4\\Experts</code>, then right-click <b>Expert Advisors → Refresh</b> in the Navigator.</li>
        <li><b>Tools → Options → Expert Advisors</b>: tick <b>Allow WebRequest for listed URL</b> and add <code>${server}</code>.</li>
        <li>Drag <b>GoldbookSync</b> onto any one chart, tick <b>Allow live trading</b>, press OK, and make sure the <b>AutoTrading</b> button is on. (It never places trades — MT4 just requires the switch for EAs to run.)</li>
        <li>In the Account History tab right-click → <b>All History</b> so older trades can sync too.</li>
      </ol>
      <p class="muted">Keep one chart of each symbol you trade open in MT4 so the EA can screenshot it. Broker time offset: ${off == null ? 'unknown until first sync' : 'UTC' + (off >= 0 ? '+' : '−') + Math.abs(off / 3600)}.</p>
      <div class="keyrow"><label>API key<input readonly value="${esc(st.apiKey)}" id="key"></label>
        <button class="btn" id="copykey">Copy</button><button class="btn" id="regen">New key</button></div>
      <hr>
      <h3>No EA? Import a statement</h3>
      <p class="muted">MT4 → Account History → right-click → <b>Save as Report</b>, then pick the file. Re-importing the same trades updates them instead of duplicating.</p>
      <label class="btn">Choose Statement.htm<input type="file" id="stmt" accept=".htm,.html" hidden></label>
    </section>

    <section class="card">
      <h2>TradingView</h2>
      <h3>Chart pictures</h3>
      <p>On TradingView press <kbd>Alt</kbd>+<kbd>S</kbd> (or the camera icon → <b>Copy link</b>) and paste the link on a trade page — Goldbook downloads and keeps the picture. Or use <b>Copy image</b> and press <kbd>Ctrl</kbd>+<kbd>V</kbd> on the trade page.</p>
      <h3>Symbol names</h3>
      <form id="tvset">
        <div class="row2"><label>Default exchange prefix<input name="tvPrefix" value="${esc(st.tvPrefix)}" placeholder="OANDA"></label><span></span></div>
        <label>Exceptions <small class="muted">(one per line: MT4 symbol = TradingView symbol)</small><textarea name="symbolMap" rows="3" placeholder="GOLD=OANDA:XAUUSD\nUS30.cash=TVC:DJI">${esc(st.symbolMap)}</textarea></label>
        <button class="btn">Save</button>
      </form>
      <h3>Alerts webhook <small class="muted">(optional, needs a paid TradingView plan)</small></h3>
      <p>TradingView alerts can log themselves into Goldbook; they show on the trade they belong to. TradingView can only call a public address, so run a tunnel such as <code>cloudflared tunnel --url ${server}</code> and use the address it prints. Only the webhook works through the tunnel — your journal stays private.</p>
      <label>Webhook URL<input readonly value="https://YOUR-TUNNEL-ADDRESS/api/tradingview/webhook"></label>
      <label>Alert message (paste into the alert's "Message" box)<textarea readonly rows="7" id="tvmsg">${esc(tvMsg)}</textarea></label>
      <button class="btn" id="copymsg">Copy message</button>
    </section>

    <section class="card">
      <div class="card-head"><h2>Recent TradingView alerts</h2></div>
      ${alerts.length ? `<table class="tbl"><thead><tr><th>Received (UTC)</th><th>Symbol</th><th>Side</th><th>Price</th><th>Message</th><th></th></tr></thead><tbody>
        ${alerts.map(a => `<tr><td>${fmtTime(a.receivedAt)}</td><td>${esc(a.symbol)}</td><td>${esc(a.side)}</td><td>${a.price ?? ''}</td><td>${esc(a.message)}</td><td><button class="link danger" data-delalert="${a.id}">✕</button></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">None yet.</p>'}
    </section>

    <section class="card"><h2>Backup</h2><p class="muted">Everything lives in the <code>data</code> folder next to the app. Download a copy of the journal (pictures stay in <code>data/images</code>).</p>
      <a class="btn" href="/api/export">Download backup (.json)</a></section>`;

  const copy = (text, what) => navigator.clipboard.writeText(text).then(() => toast(what + ' copied'));
  $('#copykey').onclick = () => copy(st.apiKey, 'Key');
  $('#copymsg').onclick = () => copy($('#tvmsg').value, 'Message');
  $('#regen').onclick = async () => {
    if (!confirm('Make a new key? The EA and TradingView alerts will stop working until you update them with the new key.')) return;
    await api('/settings/regenerate-key', { body: {} }); route();
  };
  $('#stmt').onchange = e => importStatement(e.target.files[0]);
  $('#tvset').onsubmit = async e => { e.preventDefault(); await api('/settings', { method: 'PUT', body: readForm(e.target) }); await getSettings(true); toast('Saved'); };
  $$('[data-delalert]').forEach(b => b.onclick = async () => { await api('/alerts/' + b.dataset.delalert, { method: 'DELETE' }); route(); });
}

route();
