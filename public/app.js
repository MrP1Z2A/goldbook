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
const sourceLabel = t => ({ mt4: 'MT4 sync', mt5: 'MT5 sync', 'mt4-statement': 'MT4 statement', manual: 'Manual' }[t.source] || t.source) + (t.ticket ? ` · #${t.ticket}` : '');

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

// ---------- TradingView live chart (TradingView's free embeddable widget) ----------
const dark = () => !matchMedia('(prefers-color-scheme: light)').matches;
function tvWidget(el, symbol, interval = '15') {
  el.innerHTML = '<div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div></div>';
  const s = document.createElement('script');
  s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
  s.async = true;
  s.textContent = JSON.stringify({
    autosize: true, symbol, interval, timezone: 'Etc/UTC', theme: dark() ? 'dark' : 'light', style: '1', locale: 'en',
    allow_symbol_change: true, calendar: false, support_host: 'https://www.tradingview.com',
  });
  el.firstChild.appendChild(s);
}

// ---------- chart picture of a trade (drawn by Goldbook from the MT4 candles) ----------
async function tradePicture(t) {
  const W = 1200, H = 600, HEAD = 64;
  const box = document.createElement('div');
  box.style.cssText = `position:fixed;left:-20000px;top:0;width:${W}px;height:${H}px`;
  document.body.appendChild(box);
  const rp = new TradeReplay(box, t);
  try {
    rp.showAll();
    // Frame the trade: some context before the entry, a little after the exit.
    const span = Math.max(1, rp.exitIdx - rp.entryIdx);
    rp.chart.timeScale().setVisibleLogicalRange({ from: rp.entryIdx - Math.max(30, span), to: rp.exitIdx + Math.max(8, span / 3) });
    await new Promise(r => setTimeout(r, 80));
    const shot = rp.chart.takeScreenshot();
    const k = shot.width / W, css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const c = document.createElement('canvas');
    c.width = shot.width; c.height = shot.height + HEAD * k;
    const g = c.getContext('2d');
    g.scale(k, k);
    g.fillStyle = css('--panel'); g.fillRect(0, 0, W, HEAD);
    g.textBaseline = 'middle';
    g.fillStyle = css('--text'); g.font = '700 22px system-ui, Segoe UI, sans-serif';
    const title = `${t.symbol}  ${t.side.toUpperCase()}  ${t.lots ?? ''} lots`;
    g.fillText(title, 18, 24);
    g.fillStyle = css('--muted'); g.font = '14px system-ui, Segoe UI, sans-serif';
    g.fillText(`${fmtTime(t.openTime)} → ${fmtTime(t.closeTime)} · Entry ${t.openPrice} · Exit ${t.closePrice}${t.sl ? ' · SL ' + t.sl : ''}${t.tp ? ' · TP ' + t.tp : ''}`, 18, 48);
    g.textAlign = 'right';
    g.fillStyle = t.netProfit >= 0 ? css('--pos') : css('--neg'); g.font = '700 26px system-ui, Segoe UI, sans-serif';
    g.fillText(fmtMoney(t.netProfit) + (t.rMultiple != null ? '  ' + fmtR(t.rMultiple) : ''), W - 18, HEAD / 2);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(shot, 0, HEAD * k);
    return c.toDataURL('image/png');
  } finally { rp.destroy(); box.remove(); }
}

// ---------- desktop app: your signed-in TradingView docked beside Goldbook ----------
const desktop = window.goldbookDesktop || null;
const tv = { view: null, ready: false };
const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
const tvOpen = () => !!desktop && !$('#tvdock').hidden;

function setTvPanel(open) {
  if (!desktop) return;
  $('#tvdock').hidden = $('#tvsplit').hidden = !open;
  $('#tvtoggle').classList.toggle('on', open);
  pref('gb-tv-open', open ? '1' : '0');
  if (open && !tv.view) {
    const w = document.createElement('webview');
    w.setAttribute('partition', 'persist:tradingview');
    w.setAttribute('allowpopups', '');
    w.setAttribute('webpreferences', 'backgroundThrottling=no');
    w.setAttribute('src', 'https://www.tradingview.com/chart/?symbol=' + encodeURIComponent(pref('gb-tv-symbol') || 'OANDA:XAUUSD'));
    w.addEventListener('dom-ready', () => { tv.ready = true; });
    $('#tvdock').appendChild(w);
    tv.view = w;
  }
}

function setTvWide(on) {
  document.body.classList.toggle('tv-wide', on);
  $('#tvwide').textContent = on ? 'Split screen' : 'Full screen';
  if (!on && location.hash === '#/chart') location.hash = '#/'; // the Chart page is TradingView only
}
function closeTvPanel() {
  setTvWide(false);
  setTvPanel(false);
}

// Show a symbol in the panel (opens it if needed).
function showInTradingView(sym) {
  if (!desktop) return openMyTradingView(sym);
  pref('gb-tv-symbol', sym);
  if (tv.view) { tv.ready = false; tv.view.loadURL('https://www.tradingview.com/chart/?symbol=' + encodeURIComponent(sym)); }
  setTvPanel(true);
}

// Photo of the TradingView panel. With `symbol`, only if TradingView is showing that symbol.
async function tradingViewPhoto(symbol) {
  if (!tvOpen() || !tv.view || !tv.ready) return null;
  if (symbol) {
    const base = symbol.split(':').pop().toUpperCase();
    if (!String(tv.view.getTitle() || '').toUpperCase().includes(base)) return null;
  }
  return desktop.captureTradingView(tv.view.getWebContentsId());
}

function setupDesktop() {
  if (!desktop) return;
  document.body.classList.add('desktop');
  const w = Number(pref('gb-tv-width'));
  if (w > 300) document.body.style.setProperty('--tvw', w + 'px');
  $('#tvtoggle').hidden = false;
  $('#tvtoggle').onclick = () => { if (tvOpen()) closeTvPanel(); else setTvPanel(true); };
  // Buttons on the panel itself: full screen <-> split screen, and close.
  $('#tvwide').onclick = () => setTvWide(!document.body.classList.contains('tv-wide'));
  $('#tvclose').onclick = closeTvPanel;
  setTvPanel(pref('gb-tv-open') !== '0');
  // Drag the divider to resize the panel.
  $('#tvsplit').onpointerdown = e => {
    e.preventDefault();
    document.body.classList.add('dragging');
    const move = ev => {
      const px = Math.max(320, Math.min(window.innerWidth - 380, window.innerWidth - ev.clientX));
      document.body.style.setProperty('--tvw', px + 'px');
      pref('gb-tv-width', String(Math.round(px)));
    };
    const up = () => { document.body.classList.remove('dragging'); removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
}

// ---------- trading account switcher ----------
// 'all', an account number, or '' (trades with no account, e.g. added by hand).
// Not chosen yet = follow the account MT4 is logged into.
let accountChoice = pref('gb-account');
const accountLabel = a => (a.account === '' ? 'Added by hand' : '#' + a.account);
const inAccount = t => accountChoice == null || accountChoice === 'all' || String(t.account ?? '') === accountChoice;
const accountTrades = async () => (await api('/trades')).filter(inAccount);

async function setupAccounts(rerender) {
  let data;
  try { data = await api('/accounts'); } catch { return; }
  const sel = $('#acct');
  if (accountChoice == null || (accountChoice !== 'all' && !data.accounts.some(a => a.account === accountChoice))) {
    accountChoice = data.live || data.accounts[0]?.account || 'all';
  }
  const total = data.accounts.reduce((s, a) => s + a.trades, 0);
  sel.innerHTML = `<option value="all">All accounts (${total})</option>` + data.accounts.map(a =>
    `<option value="${esc(a.account)}" title="${esc(a.server || a.broker || '')}">${esc(accountLabel(a))} (${a.trades})${a.account === data.live ? (data.livePlatform === 'mt5' ? ' · in MT5' : ' · in MT4') : ''}</option>`).join('');
  sel.title = 'Trading account — the number in brackets is how many trades it has';
  sel.value = accountChoice;
  sel.hidden = data.accounts.length < 2;
  sel.onchange = () => { accountChoice = sel.value; pref('gb-account', sel.value); route(); };
  if (rerender) route();
}

// While Goldbook is open, save a picture of each newly closed trade (winners by default).
let autoBusy = false;
const autoFailed = new Set();
async function autoChartPictures() {
  if (autoBusy) return;
  autoBusy = true;
  try {
    const st = await getSettings(true), ac = st.autoChart || {};
    if (!ac.mode || ac.mode === 'off') return;
    const off = st.brokerGmtOffset ?? 0;
    const due = (await api('/trades')).filter(t => t.status === 'closed' && !t.autoChart && t.netProfit != null
      && !autoFailed.has(t.id) && (ac.mode === 'all' || t.netProfit > 0) && t.closeTime - off >= (ac.since || 0));
    const nowBroker = Date.now() / 1000 + off;
    for (const s of due.slice(0, 5)) {
      try {
        // Desktop app: photograph your real TradingView if it shows this symbol and the trade just closed.
        // That needs no MT4 candles. Otherwise Goldbook draws the chart from the candles, if it has them.
        const fresh = nowBroker - s.closeTime < 600;
        const photo = fresh ? await tradingViewPhoto(tvSymbol(s.symbol, st)).catch(() => null) : null;
        let dataUrl = photo;
        if (!dataUrl && s.hasBars) dataUrl = await tradePicture(await api('/trades/' + s.id));
        if (!dataUrl) { if (!fresh) autoFailed.add(s.id); continue; } // fresh: TradingView may still be loading — retry
        await api(`/trades/${s.id}/images`, { body: {
          kind: 'auto-chart', dataUrl, caption: photo ? 'TradingView at close (auto)' : 'Chart at close (auto)',
        } });
        toast(`Saved a ${photo ? 'TradingView photo' : 'chart picture'} of ${s.symbol} ${fmtMoney(s.netProfit)}`);
      } catch (e) { autoFailed.add(s.id); console.warn('Chart picture failed', s.id, e); }
    }
  } catch (e) { console.warn('Chart pictures', e); } finally { autoBusy = false; }
}

// ---------- router ----------
let cleanups = [];
const onLeave = fn => cleanups.push(fn);
const routes = [
  [/^#?\/?$/, dashboard, 'dash'],
  [/^#\/trades(?:\?(.*))?$/, tradesList, 'trades'],
  [/^#\/trade\/(\w+)$/, tradeDetail, 'trades'],
  [/^#\/new$/, newTrade, 'new'],
  [/^#\/chart$/, chartView, 'chart'],
  [/^#\/calc$/, calcView, 'calc'],
  [/^#\/live$/, liveView, 'live'],
  [/^#\/plans(?:\/(\w+))?$/, planView, 'plans'],
  [/^#\/mind(?:\?(.*))?$/, mindView, 'mind'],
  [/^#\/report(?:\/(\w+))?$/, reportView, 'report'],
  [/^#\/settings$/, settingsView, 'settings'],
];
async function route() {
  cleanups.forEach(fn => fn()); cleanups = [];
  const hash = location.hash || '#/';
  const [re, fn, nav] = routes.find(([re]) => re.test(hash)) || routes[0];
  $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === nav));
  view.innerHTML = '<p class="muted pad">Loading…</p>';
  try { await fn(...(hash.match(re) || []).slice(1)); window.scrollTo(0, 0); view.scrollTop = 0; }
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
  const trades = await accountTrades();
  const [prop, liveNow] = await Promise.all([api('/prop').catch(() => null), api('/mt4/live').catch(() => null)]);
  const liveAccount = liveNow?.connected ? String(liveNow.account.number) : '';
  const propSection = `<section class="card" id="prop">${propCardHtml(prop, liveAccount)}</section>`;
  if (!trades.length && accountChoice && accountChoice !== 'all') {
    view.innerHTML = `<div class="card hero"><h1>No trades on ${accountChoice === '' ? 'hand-added trades' : 'account #' + esc(accountChoice)} yet</h1>
      <p>Trades you open on this account in MetaTrader 4 appear here automatically. Your other accounts are in the account menu at the top.</p>
      <p><a class="btn" href="#/live">Watch live trades</a> <button class="btn" id="showall">Show all accounts</button></p></div>${propSection}`;
    bindPropCard();
    $('#showall').onclick = () => { accountChoice = 'all'; pref('gb-account', 'all'); $('#acct').value = 'all'; route(); };
    return;
  }
  if (!trades.length) {
    view.innerHTML = `<div class="card hero"><h1>Welcome to Goldbook</h1>
      <p>Your trades will appear here automatically once MetaTrader 4 is connected.</p>
      <p><a class="btn primary" href="#/settings">Connect MetaTrader 4 & TradingView</a> <a class="btn" href="#/new">Add a trade by hand</a></p></div>`;
    return;
  }
  const closed = trades.filter(t => t.status === 'closed' && t.netProfit != null).sort((a, b) => a.closeTime - b.closeTime);
  const open = trades.filter(t => t.status === 'open');
  const s = computeStats(closed);
  const st = await getSettings(true);
  goals = st.goals || {};
  const periods = goalPeriods(closed, st);
  const hit = periods.filter(p => p.limit && p.net <= -p.limit);
  const lim = await api('/limits').catch(() => null);
  view.innerHTML = `
    <div class="page-head"><h1>Dashboard</h1><a class="btn" href="#/trades">All trades →</a></div>
    ${hit.length ? `<div class="alert-stop"><b>Loss limit reached</b> — ${hit.map(p => `${p.name.toLowerCase()} ${fmtMoney(p.net)} (limit −${p.limit})`).join(', ')}. Stop trading for the ${hit[0].unit}.</div>` : ''}
    ${lim?.reached ? `<div class="alert-stop"><b>Max trades reached</b> — ${lim.used} of ${lim.max} trades today. Goldbook won't send new orders until the next day.</div>` : ''}
    <section class="card" id="goals">${goalsCard(periods, lim)}</section>
    ${propSection}
    <section class="kpis">
      ${kpi('Net P/L', fmtMoney(s.net), cls(s.net))}${kpi('Closed trades', `${s.count} <small>${s.wins}W / ${s.losses}L</small>`)}
      ${kpi('Win rate', pct(s.winRate))}${kpi('Profit factor', s.pf == null ? '—' : s.pf === Infinity ? '∞' : s.pf.toFixed(2))}
      ${kpi('Avg win', fmtMoney(s.avgWin), 'pos')}${kpi('Avg loss', fmtMoney(s.avgLoss), 'neg')}
      ${kpi('Expectancy / trade', fmtMoney(s.expectancy), cls(s.expectancy))}${kpi('Avg R', fmtR(s.avgR), cls(s.avgR))}
    </section>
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
  renderCalendar(closed);
  bindGoals();
  bindPropCard();
}

// ---------- profit targets & loss limits ----------
let goals = {};
const PERIODS = [['daily', 'Today', 'day'], ['weekly', 'This week', 'week'], ['monthly', 'This month', 'month']];

// "Now" on the broker's clock, so periods line up with MT4 trade times.
function goalPeriods(closed, st) {
  const now = new Date((Date.now() / 1000 + (st.brokerGmtOffset ?? 0)) * 1000);
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000;
  const starts = { daily: day, weekly: day - ((now.getUTCDay() + 6) % 7) * 86400, monthly: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000 };
  return PERIODS.map(([key, name, unit]) => {
    const ts = closed.filter(t => t.closeTime >= starts[key]);
    return { key, name, unit, net: ts.reduce((a, t) => a + t.netProfit, 0), n: ts.length, target: goals[key + 'Target'], limit: goals[key + 'Limit'] };
  });
}

function goalBar(p) {
  const money = v => Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let status, state = '';
  if (p.limit && p.net <= -p.limit) { status = 'Loss limit hit — stop trading'; state = 'stop'; }
  else if (p.target && p.net >= p.target) { status = 'Target reached'; state = 'done'; }
  else status = [p.target && `${money(p.target - p.net)} to target`, p.limit && `${money(p.limit + p.net)} before limit`].filter(Boolean).join(' · ') || '';
  // Left half runs 0 → −limit, right half 0 → +target.
  const side = p.net >= 0 ? p.target : p.limit;
  const w = side ? Math.min(1, Math.abs(p.net) / side) * 50 : p.net ? 50 : 0;
  const fill = p.net >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
  return `<div class="goal ${state}">
    <div class="goal-top"><b>${p.name}</b><span class="${cls(p.net)}">${fmtMoney(p.net)}</span></div>
    <div class="goal-bar"><i class="${p.net >= 0 ? 'pos' : 'neg'}" style="${fill}"></i></div>
    <div class="goal-ends muted"><span>${p.limit ? '−' + money(p.limit) : 'no limit'}</span><span>${p.n} trade${p.n === 1 ? '' : 's'}</span><span>${p.target ? '+' + money(p.target) : 'no target'}</span></div>
    <div class="goal-status">${status}</div></div>`;
}

// Max trades per day: today's count against your limit (counted by the server for the account MT4 is on).
function tradesTodayCard(lim) {
  if (!lim?.max) return '';
  const resets = new Date(lim.resetsAt * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore' });
  const pctUsed = Math.min(100, (lim.used / lim.max) * 100);
  return `<div class="goal ${lim.reached ? 'stop' : ''}">
    <div class="goal-top"><b>Trades today</b><span class="${lim.reached ? 'neg' : ''}">${lim.used} / ${lim.max}</span></div>
    <div class="goal-bar"><i class="${lim.reached ? 'neg' : 'pos'}" style="left:0;width:${pctUsed}%"></i></div>
    <div class="goal-ends muted"><span>${lim.account ? '#' + esc(lim.account) : ''}</span><span>new day ${resets} SGT</span></div>
    <div class="goal-status">${lim.reached ? 'Max trades reached — no new trades today' : `${lim.remaining} trade${lim.remaining === 1 ? '' : 's'} left today`}</div></div>`;
}

function goalsCard(periods, lim) {
  const any = periods.some(p => p.target || p.limit) || !!lim?.max;
  const n = (name, label) => `<label><input name="${name}" aria-label="${label}" type="number" min="0" step="any" value="${goals[name] ?? ''}" placeholder="off"></label>`;
  return `<div class="card-head"><h2>Daily rules</h2><button class="btn sm" id="editgoals">${any ? 'Edit' : 'Set them'}</button></div>
    ${any ? `<div class="goals">${tradesTodayCard(lim)}${periods.filter(p => p.target || p.limit).map(goalBar).join('')}</div>`
      : '<p class="muted">Set how much you want to make, the most you\'re willing to lose per day, week or month, and how many trades you allow yourself per day. Goldbook tracks them and stops new orders once you hit the trade limit.</p>'}
    <form id="goalform" hidden>
      <p class="muted">Amounts in your account currency. Leave a box empty to turn it off.</p>
      <div class="goal-grid">
        <span></span><b>Profit target</b><b>Loss limit</b>
        ${PERIODS.map(([k, name]) => `<b>${name.replace('This ', '').replace('Today', 'Day').replace(/^./, c => c.toUpperCase())}</b>${n(k + 'Target', `${k} profit target`)}${n(k + 'Limit', `${k} loss limit`)}`).join('')}
      </div>
      <div class="goal-grid goal-grid-2">
        <b>Max trades per day</b><label><input name="maxTrades" aria-label="Max trades per day" type="number" min="0" step="1" value="${goals.maxTrades ?? ''}" placeholder="off"></label>
        <small class="muted">After this many trades in a day, Goldbook won't send new orders until the next day.</small>
      </div>
      <button class="btn primary">Save</button> <button type="button" class="btn" id="cancelgoals">Cancel</button>
    </form>`;
}

function bindGoals() {
  const form = $('#goalform');
  $('#editgoals').onclick = () => { form.hidden = !form.hidden; };
  $('#cancelgoals').onclick = () => { form.hidden = true; };
  form.onsubmit = async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    try { await api('/settings', { method: 'PUT', body: { goals: body } }); toast('Saved'); route(); } catch (err) { toast(err.message, true); }
  };
}

function renderCalendar(closed) {
  const el = $('#cal');
  const daily = new Map();
  for (const t of closed) { const k = fmtDay(t.closeTime); const d = daily.get(k) || { net: 0, n: 0 }; d.net += t.netProfit; d.n++; daily.set(k, d); }
  const first = new Date(calMonth), y = first.getUTCFullYear(), m = first.getUTCMonth();
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  let monthNet = 0, cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="day empty"></div>';
  for (let d = 1; d <= days; d++) {
    const key = new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10), v = daily.get(key);
    if (v) monthNet += v.net;
    cells += v
      ? `<div class="day has ${cls(v.net)}${goals.dailyLimit && v.net <= -goals.dailyLimit ? ' stop' : goals.dailyTarget && v.net >= goals.dailyTarget ? ' done' : ''}" data-href="#/trades?day=${key}" title="${v.n} trade(s)${goals.dailyLimit && v.net <= -goals.dailyLimit ? ' · loss limit hit' : goals.dailyTarget && v.net >= goals.dailyTarget ? ' · target reached' : ''}"><span>${d}</span><b>${fmtMoney(v.net)}</b><small>${v.n} tr</small></div>`
      : `<div class="day"><span>${d}</span></div>`;
  }
  el.innerHTML = `<div class="card-head"><h2>${first.toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })} <span class="${cls(monthNet)}">${fmtMoney(monthNet)}</span></h2>
    <div><button class="btn sm" data-m="-1">‹</button><button class="btn sm" data-m="1">›</button></div></div>
    <div class="cal"><div class="dow">Mon</div><div class="dow">Tue</div><div class="dow">Wed</div><div class="dow">Thu</div><div class="dow">Fri</div><div class="dow">Sat</div><div class="dow">Sun</div>${cells}</div>`;
  $$('[data-m]', el).forEach(b => b.onclick = () => { const d = new Date(calMonth); calMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + +b.dataset.m, 1); renderCalendar(closed); });
}

// ---------- trades list ----------
async function tradesList(query) {
  const params = new URLSearchParams(query || '');
  const trades = await accountTrades();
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
      <div class="card-head"><h2>Replay</h2><span class="muted">${hasBars ? `${t.bars.data.length} bars${t.bars.tf ? ' · M' + t.bars.tf : ''} from ${t.source === 'mt5' ? 'MT5' : 'MT4'}` : ''}</span></div>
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
          <p class="muted">${t.source === 'manual'
            ? 'Trades added by hand have no candles — add your TradingView screenshots below instead.'
            : 'MetaTrader hadn\'t sent usable candles for this trade. To fetch them, open the GoldbookSync EA\'s inputs in MT4/MT5 and set <b>Re-send trades closed in the last N days</b> to cover it.'}</p></div>`}
    </section>

    <form id="tf" class="grid2">
      <section class="card"><h2>Journal</h2>${journalFields(t, setups)}</section>
      <section class="card"><h2>Trade details</h2>${detailFields(t)}
        <div class="form-actions"><button class="btn primary">Save</button></div></section>
    </form>

    <section class="card">
      <div class="card-head"><h2>Pictures</h2>
        <div>${desktop ? '<button class="btn" id="tvphoto">Photo of my TradingView</button> ' : ''}${hasBars && t.status === 'closed' ? '<button class="btn" id="snap">Save chart picture</button> ' : ''}<label class="btn">Upload<input type="file" id="up" accept="image/*" multiple hidden></label></div></div>
      <div class="drop" id="drop"><span>Paste a chart image (<kbd>Ctrl</kbd>+<kbd>V</kbd>), paste a TradingView snapshot link, or drop files here.</span>
        <form id="tvform" class="tv-inline"><input name="link" placeholder="https://www.tradingview.com/x/…"><button class="btn">Add snapshot</button></form></div>
      <div class="gallery" id="gallery"></div>
    </section>

    <section class="card">
      <div class="card-head"><h2>TradingView</h2><div>${desktop
        ? `<button class="btn" id="mytv">Show ${esc(tvSym)} in my TradingView</button>`
        : `<button class="btn" id="livechart">Show live ${esc(tvSym)} chart</button> <button class="btn" id="mytv">Open my TradingView ↗</button>`}</div></div>
      <div id="tvlive" class="tv-trade" hidden></div>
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
  if ($('#snap')) $('#snap').onclick = async () => {
    try { await addImage({ dataUrl: await tradePicture(t), caption: 'Chart picture' }); } catch (e) { toast(e.message, true); }
  };
  $('#mytv').onclick = () => showInTradingView(tvSym);
  if ($('#tvphoto')) $('#tvphoto').onclick = async () => {
    try {
      const shot = await tradingViewPhoto();
      if (!shot) return toast('Open the TradingView panel first (TradingView button, top right)', true);
      await addImage({ dataUrl: shot, caption: 'TradingView photo' });
    } catch (e) { toast(e.message, true); }
  };
  if ($('#livechart')) $('#livechart').onclick = e => {
    const box = $('#tvlive');
    if (!box.hidden) { box.hidden = true; box.innerHTML = ''; e.target.textContent = `Show live ${tvSym} chart`; return; }
    box.hidden = false; e.target.textContent = 'Hide live chart';
    const tf = t.bars?.tf || 15;
    tvWidget(box, tvSym, tf >= 43200 ? 'M' : tf >= 10080 ? 'W' : tf >= 1440 ? 'D' : String(tf));
  };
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

// ---------- live TradingView chart ----------
async function chartView() {
  const [st, trades] = await Promise.all([getSettings(), api('/trades')]);
  const sym = tvSymbol(trades[0]?.symbol || 'XAUUSD', st);
  if (desktop) {
    // Desktop app: your own TradingView fills the window.
    setTvPanel(true);
    setTvWide(true);
    onLeave(() => { document.body.classList.remove('tv-wide'); $('#tvwide').textContent = 'Full screen'; });
    view.innerHTML = '';
    return;
  }
  view.innerHTML = `
    <div class="page-head"><h1>Chart</h1><button class="btn primary" id="mytv">Open my TradingView ↗</button></div>
    <p class="muted tv-note">Live TradingView chart — change the symbol in its top-left corner. This embedded chart can't sign in to your TradingView account (TradingView doesn't allow it), so your own layouts, indicators and drawings aren't here. <b>Open my TradingView</b> opens your signed-in TradingView in its own window; sign in there once and it stays signed in.</p>
    <div class="card tv-full" id="tv"></div>`;
  tvWidget($('#tv'), sym);
  $('#mytv').onclick = () => openMyTradingView(sym);
}

// Your real TradingView (signed in, with your layouts) in one reusable window beside Goldbook.
function openMyTradingView(sym) {
  const w = Math.min(1500, screen.availWidth), h = Math.min(950, screen.availHeight);
  const win = window.open(`https://www.tradingview.com/chart/?symbol=${encodeURIComponent(sym)}`, 'goldbook-tradingview', `width=${w},height=${h}`);
  if (win) { win.opener = null; win.focus(); }
}

// ---------- new trade ----------
async function newTrade() {
  const all = await api('/trades');
  const setups = [...new Set(all.map(x => x.setup).filter(Boolean))];
  view.innerHTML = `<div class="page-head"><h1>New trade</h1></div>
    <p class="muted">Most trades arrive from MT4/MT5 by themselves — use this for trades from other platforms. You can add pictures after saving.</p>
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
      <div class="card-head"><h2>MetaTrader 4 / 5 — automatic sync</h2>
        <span class="status ${last ? 'ok' : ''}">${last ? `Last sync ${fmtTime(last.at - new Date().getTimezoneOffset() * 60)} · account ${esc(last.account)} ${esc(last.broker)}` : 'Not connected yet'}</span></div>
      <p>The <b>GoldbookSync</b> Expert Advisor sends every trade you open or close — with prices, profit, commission, swap, a chart screenshot at entry and exit, and the candles needed for replay. While MT4 is running, your open trades also show on the <a href="#/live">Live</a> page, updated every second (needs GoldbookSync 1.20 or later).</p>
      <ol class="steps">
        <li><a class="btn primary" href="/api/mt4/ea">Download GoldbookSync.mq4</a> <small class="muted">(already contains your key)</small></li>
        <li>In MT4: <b>File → Open Data Folder</b>, put the file in <code>MQL4\\Experts</code>, then right-click <b>Expert Advisors → Refresh</b> in the Navigator.</li>
        <li><b>Tools → Options → Expert Advisors</b>: tick <b>Allow WebRequest for listed URL</b> and add <code>${esc(st.mt4Url)}</code> (exactly this, with no port — MT4 rejects other ports with error 5200).</li>
        <li>Drag <b>GoldbookSync</b> onto any one chart, tick <b>Allow live trading</b>, press OK, and make sure the <b>AutoTrading</b> button is on. (It only reads your trades unless you set its input <b>InpAllowTrading</b> to true, which lets you place orders from the <a href="#/calc">Calculator</a> and close or change trades on the <a href="#/live">Live</a> page.)</li>
        <li>In the Account History tab right-click → <b>All History</b> so older trades can sync too.</li>
      </ol>
      <h3>Using MetaTrader 5?</h3>
      <ol class="steps">
        <li><a class="btn primary" href="/api/mt5/ea">Download GoldbookSync.mq5</a> <small class="muted">(the MT5 version — already contains your key)</small></li>
        <li>In MT5: <b>File → Open Data Folder</b>, put the file in <code>MQL5\\Experts</code>, then in the Navigator right-click <b>Expert Advisors → Refresh</b>. (If MT5 shows it without an icon, double-click it once: MetaEditor opens — press <b>Compile</b> (F7) and close it.)</li>
        <li><b>Tools → Options → Expert Advisors</b>: tick <b>Allow WebRequest for listed URL</b> and add <code>${esc(st.mt4Url)}</code> (no port).</li>
        <li>Drag <b>GoldbookSync</b> onto any one chart and press OK. To place orders from Goldbook as well, tick <b>Allow Algo Trading</b> (Common tab), set the input <b>InpAllowTrading</b> to true, and switch the <b>Algo Trading</b> button on.</li>
      </ol>
      <p class="muted">Your MT5 account shows up as its own account in the account menu at the top. MT5 trades are labelled "MT5 sync". The statement import below is for MT4 reports only.</p>
      <p class="muted">Keep one chart of each symbol you trade open in MT4/MT5 so the EA can screenshot it. Broker time offset: ${off == null ? 'unknown until first sync' : 'UTC' + (off >= 0 ? '+' : '−') + Math.abs(off / 3600)}.</p>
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
      <h3>Automatic chart picture</h3>
      <p class="muted">When a trade closes, Goldbook saves a picture to the trade. In the desktop app it photographs your TradingView panel if it's showing that symbol; otherwise it draws the chart (entry, exit, SL, TP and the result) from the MT4 candles. Trades that close while Goldbook is closed get a drawn picture the next time you open it.</p>
      <div class="row2"><label>Save a picture for
        <select id="autochart">
          <option value="wins"${(st.autoChart?.mode || 'wins') === 'wins' ? ' selected' : ''}>Winning trades</option>
          <option value="all"${st.autoChart?.mode === 'all' ? ' selected' : ''}>Every closed trade</option>
          <option value="off"${st.autoChart?.mode === 'off' ? ' selected' : ''}>Off</option>
        </select></label><span></span></div>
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

    <section class="card">
      <div class="card-head"><h2>Claude — reports</h2><span class="status ${st.anthropicKeySet ? 'ok' : ''}">${st.anthropicKeySet ? 'API key saved' : 'No API key yet'}</span></div>
      <p>The <a href="#/report">Report</a> page uses Claude to review your day, week or month. It needs an Anthropic API key: create one at <b>console.anthropic.com</b> → API keys, then paste it here. It's stored only in Goldbook's <code>data</code> folder on this computer and is never shown again or put in backups. Each report is billed to that key, usually a few cents.</p>
      <form id="claudeset" class="keyrow">
        <label>Anthropic API key<input name="anthropicKey" type="password" autocomplete="off" placeholder="${st.anthropicKeySet ? '•••••••• (saved — paste a new one to replace it)' : 'sk-ant-…'}"></label>
        <button class="btn primary">Save key</button>${st.anthropicKeySet ? ' <button type="button" class="btn danger" id="claudedel">Remove key</button>' : ''}
      </form>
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
  $('#claudeset').onsubmit = async e => {
    e.preventDefault();
    const key = e.target.anthropicKey.value.trim();
    if (!key) return toast('Paste your Anthropic API key first', true);
    try { await api('/settings', { method: 'PUT', body: { anthropicKey: key } }); toast('API key saved'); route(); }
    catch (err) { toast(err.message, true); }
  };
  if ($('#claudedel')) $('#claudedel').onclick = async () => {
    if (!confirm('Remove the Anthropic API key from Goldbook? Reports stop working until you add one again.')) return;
    await api('/settings', { method: 'PUT', body: { anthropicKey: '' } }); toast('API key removed'); route();
  };
  $('#autochart').onchange = async e => {
    await api('/settings', { method: 'PUT', body: { autoChartMode: e.target.value } });
    toast('Saved'); autoChartPictures();
  };
}

setupDesktop();
setupAccounts().finally(route);              // pick the account before the first page shows
setInterval(() => setupAccounts(false), 30000); // notice a new account when you log into it in MT4
autoChartPictures();
setInterval(autoChartPictures, desktop ? 5000 : 20000); // desktop: photo soon after the close
