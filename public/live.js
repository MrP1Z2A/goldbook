'use strict';
/* Live page: watch the trades you have open in MT4, updating every second. Read-only.
   Uses helpers from app.js ($, $$, api, esc, fmtMoney, fmtDur, cls, toast, onLeave, view, getSettings,
   tvSymbol, showInTradingView, desktop) and money/fix/pipSize/isMetal from calc.js. */

const LIVE_TYPES = { 0: 'Buy', 1: 'Sell', 2: 'Buy limit', 3: 'Sell limit', 4: 'Buy stop', 5: 'Sell stop' };
const liveHistory = new Map(); // ticket -> recent prices for the little chart (kept while Goldbook is open)

function sparkline(points, up) {
  if (points.length < 2) return '<svg class="spark" viewBox="0 0 200 40"></svg>';
  const min = Math.min(...points), max = Math.max(...points), span = max - min || 1;
  const xy = points.map((p, i) => `${((i / (points.length - 1)) * 200).toFixed(1)},${(38 - ((p - min) / span) * 36).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 200 40" preserveAspectRatio="none"><polyline points="${xy}" class="${up ? 'pos' : 'neg'}"/></svg>`;
}

async function liveView() {
  const st = await getSettings();
  let journal = await api('/trades'); // to link live trades to their journal page
  const mind = await api('/mind').then(m => m.settings).catch(() => null); // after-trade meditation length
  let journalAt = Date.now();
  let lv = await api('/mt4/live');
  let known = null; // tickets seen on the previous update, to notice closed trades
  const closedNow = [];
  const status = new Map(); // ticket -> { text, st } from the last close / SL-TP change
  let busy = false;         // an order is on its way to MT4
  let canTrade = false;

  view.innerHTML = `
    <div class="page-head"><h1>Live trades</h1><span id="livestate" class="status"></span></div>
    <section class="kpis" id="liveacct"></section>
    <p class="muted small" id="livenote" hidden></p>
    <div class="alert-stop" id="livelimit" hidden></div>
    <p class="small" id="liveprop"></p>
    <section id="livepos"></section>
    <section class="card" id="livepending" hidden></section>
    <section class="card" id="liveclosed" hidden></section>
    <section class="card" id="livehelp" hidden></section>`;

  const journalId = ticket => journal.find(t => t.ticket === ticket)?.id;
  const specOf = sym => lv.symbols.find(s => s.name === sym);

  function card(o) {
    const d = o.digits ?? specOf(o.symbol)?.digits ?? 5;
    const dir = o.type === 0 ? 1 : -1;
    const net = o.profit + (o.swap || 0) + (o.commission || 0);
    const move = (o.price - o.openPrice) * dir;
    const s = specOf(o.symbol);
    // money per 1.0 price move for this position: from the broker's specs, else from the live profit
    const perPrice = s?.tickSize > 0 ? (s.tickValue / s.tickSize) * o.lots : Math.abs(move) > 1e-9 ? o.profit / move : null;
    const risk = o.sl > 0 ? Math.abs(o.openPrice - o.sl) : null;
    const r = risk ? move / risk : null;
    const atSl = o.sl > 0 && perPrice != null ? (o.sl - o.openPrice) * dir * perPrice + (o.swap || 0) + (o.commission || 0) : null;
    const atTp = o.tp > 0 && perPrice != null ? (o.tp - o.openPrice) * dir * perPrice + (o.swap || 0) + (o.commission || 0) : null;
    const pip = s ? pipSize(s) : null;
    const moveText = pip ? (move / pip).toFixed(1) + ' pips' : (move >= 0 ? '+' : '') + move.toFixed(d);
    // SL ... entry ... TP bar with the current price on it
    let bar = '';
    if (o.sl > 0 && o.tp > 0) {
      const lo = Math.min(o.sl, o.tp), hi = Math.max(o.sl, o.tp), span = hi - lo || 1;
      const pos = v => Math.max(0, Math.min(100, ((v - lo) / span) * 100));
      const slLeft = o.sl < o.tp;
      bar = `<div class="lbar"><div class="lbar-track ${slLeft ? 'sl-left' : 'sl-right'}"></div>
        <i class="lbar-entry" style="left:${pos(o.openPrice)}%" title="Entry ${fix(o.openPrice, d)}"></i>
        <i class="lbar-now ${net >= 0 ? 'pos' : 'neg'}" style="left:${pos(o.price)}%" title="Now ${fix(o.price, d)}"></i></div>
        <div class="lbar-ends muted"><span>${slLeft ? 'SL ' + fix(o.sl, d) : 'TP ' + fix(o.tp, d)}</span><span>${slLeft ? 'TP ' + fix(o.tp, d) : 'SL ' + fix(o.sl, d)}</span></div>`;
    }
    const hist = liveHistory.get(o.ticket) || [];
    const jid = journalId(o.ticket);
    const age = lv.brokerTime ? lv.brokerTime - o.openTime : null;
    return `<article class="card lcard ${net >= 0 ? 'up' : 'down'}" data-ticket="${o.ticket}">
      <div class="lcard-head">
        <div><b class="lsym">${esc(o.symbol)}</b> <span class="badge ${o.type ? 'sell' : 'buy'}">${o.type ? 'SELL' : 'BUY'}</span>
          <span class="muted">${o.lots.toFixed(2)} lots · #${o.ticket}</span></div>
        <div class="lpl ${cls(net)}">${fmtMoney(net)}</div>
      </div>
      <div class="lgrid">
        <div class="wide"><span>Entry → now</span><b>${fix(o.openPrice, d)} → ${fix(o.price, d)}</b></div>
        <div><span>Move</span><b class="${cls(move)}">${moveText}</b></div>
        <div><span>R so far</span><b class="${cls(r)}">${r != null ? (r > 0 ? '+' : '') + r.toFixed(2) + 'R' : '—'}</b></div>
        <div><span>At stop loss</span><b class="${cls(atSl)}">${o.sl > 0 ? fmtMoney(atSl) : 'no SL'}</b></div>
        <div><span>At take profit</span><b class="${cls(atTp)}">${o.tp > 0 ? fmtMoney(atTp) : 'no TP'}</b></div>
      </div>
      ${bar}
      ${sparkline(hist, net >= 0)}
      ${canTrade ? `<div class="lctl">
        <label>SL<input class="mini" data-f="sl" type="number" step="any" value="${o.sl > 0 ? fix(o.sl, d) : ''}" placeholder="none" aria-label="Stop loss for #${o.ticket}"></label>
        <label>TP<input class="mini" data-f="tp" type="number" step="any" value="${o.tp > 0 ? fix(o.tp, d) : ''}" placeholder="none" aria-label="Take profit for #${o.ticket}"></label>
        <button class="btn sm" data-act="modify">Save SL/TP</button>
        <button class="btn sm danger" data-act="close">Close trade</button>
      </div>` : ''}
      <p class="order-status ${status.get(o.ticket)?.st || ''}">${esc(status.get(o.ticket)?.text || '')}</p>
      <div class="lcard-foot muted">
        <span>Open ${age != null ? fmtDur(age) : '—'} · swap ${fmtMoney(o.swap || 0)} · commission ${fmtMoney(o.commission || 0)}${o.comment ? ' · ' + esc(o.comment) : ''}</span>
        <span>${desktop ? `<button class="link" data-tv="${esc(o.symbol)}">Show in TradingView</button>` : ''}${jid ? ` <a href="#/trade/${jid}">Journal →</a>` : ''}</span>
      </div>
    </article>`;
  }

  function render() {
    const el = id => $('#' + id);
    const a = lv.account || {};
    const positions = lv.connected ? lv.orders.filter(o => o.type <= 1) : [];
    const pending = lv.connected ? lv.orders.filter(o => o.type > 1) : [];
    const floating = positions.reduce((s, o) => s + o.profit + (o.swap || 0) + (o.commission || 0), 0);

    el('livestate').className = 'status' + (lv.connected ? ' ok' : '');
    el('livestate').textContent = lv.connected ? `Live from ${mtName(lv)} #${a.number} · updated ${lv.age ?? 0}s ago` : (lv.age != null ? `MetaTrader stopped sending ${lv.age}s ago` : 'MetaTrader not connected');
    el('liveacct').innerHTML = lv.connected ? `
      ${kpi('Floating P/L', fmtMoney(floating), cls(floating))}${kpi('Equity', money(a.equity, a.currency))}
      ${kpi('Balance', money(a.balance, a.currency))}${kpi('Free margin', money(a.freeMargin, a.currency))}` : '';

    canTrade = !tradingBlocked(lv);
    el('livenote').hidden = !lv.connected || canTrade;
    el('livenote').textContent = lv.connected && !canTrade ? 'To close trades or change SL/TP from here: ' + tradingBlocked(lv) : '';
    el('liveprop').innerHTML = propLine(prop);
    el('livelimit').hidden = !lim?.reached;
    if (lim?.reached) el('livelimit').innerHTML = `<b>Max trades reached</b> — ${lim.used} of ${lim.max} trades today. No new trades until the next day; you can still close trades and change SL/TP.`;
    // Don't redraw the cards while you're typing a new SL/TP or an order is on its way.
    const typing = el('livepos').contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    if (!typing && !busy) {
      el('livepos').innerHTML = !lv.connected ? ''
        : positions.length ? `<div class="lcards">${positions.map(card).join('')}</div>`
        : '<div class="card"><p class="muted">No open trades right now. When you open one in MetaTrader it appears here within a second.</p></div>';
      bindTradeButtons();
    }

    el('livepending').hidden = !pending.length;
    if (!pending.length) el('livepending').innerHTML = '';
    if (pending.length && !busy) {
      el('livepending').innerHTML = `<h2>Pending orders</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Ticket</th><th>Symbol</th><th>Type</th><th>Lots</th><th>Price</th><th>Now</th><th>Stop loss</th><th>Take profit</th><th></th></tr></thead><tbody>
      ${pending.map(o => { const d = o.digits ?? 5; return `<tr data-ticket="${o.ticket}"><td>#${o.ticket}</td><td><b>${esc(o.symbol)}</b></td><td><span class="badge ${o.type % 2 ? 'sell' : 'buy'}">${esc(LIVE_TYPES[o.type])}</span></td><td>${o.lots.toFixed(2)}</td><td>${fix(o.openPrice, d)}</td><td>${fix(o.price, d)}</td><td>${o.sl > 0 ? fix(o.sl, d) : '—'}</td><td>${o.tp > 0 ? fix(o.tp, d) : '—'}</td>
        <td>${canTrade ? '<button class="btn sm danger" data-act="cancel">Cancel</button>' : ''} <span class="order-status ${status.get(o.ticket)?.st || ''}">${esc(status.get(o.ticket)?.text || '')}</span></td></tr>`; }).join('')}</tbody></table></div>`;
      bindTradeButtons();
    }

    el('liveclosed').hidden = !closedNow.length;
    if (closedNow.length) el('liveclosed').innerHTML = `<div class="card-head"><h2>Closed while you watched</h2>${mind?.after ? `<a class="btn sm" href="#/mind?moment=after&min=${mind.after}&start=1">🧘 Reset: meditate ${mind.after} min</a>` : ''}</div><ul class="lclosed">${closedNow.map(c => `<li><b>${esc(c.symbol)}</b> ${c.type ? 'SELL' : 'BUY'} ${c.lots.toFixed(2)} · #${c.ticket} · last seen <span class="${cls(c.net)}">${fmtMoney(c.net)}</span>${c.jid ? ` · <a href="#/trade/${c.jid}">open in journal</a>` : Date.now() - c.seenAt < 60000 ? ' · <span class="muted">saving to the journal…</span>' : ' · <span class="muted">not in the journal yet — the EA adds it on its next sync</span>'}</li>`).join('')}</ul>`;

    el('livehelp').hidden = lv.connected;
    if (!lv.connected) el('livehelp').innerHTML = connectHelp(st);
    $$('[data-tv]').forEach(b => b.onclick = () => showInTradingView(tvSymbol(b.dataset.tv, st)));
  }

  // Close / change SL-TP / cancel, after you confirm. Goes to MT4 through the GoldbookSync EA.
  function bindTradeButtons() {
    $$('#livepos [data-act], #livepending [data-act]').forEach(b => b.onclick = async () => {
      const box = b.closest('[data-ticket]'), ticket = Number(box.dataset.ticket);
      const o = lv.orders.find(x => x.ticket === ticket);
      if (!o || busy) return;
      const d = o.digits ?? 5, net = o.profit + (o.swap || 0) + (o.commission || 0);
      let body, verb, question;
      if (b.dataset.act === 'close') {
        body = { action: 'close', ticket }; verb = 'Closing';
        question = `Close #${ticket} ${LIVE_TYPES[o.type]} ${o.lots.toFixed(2)} ${o.symbol} at market?\n\nP/L right now: ${fmtMoney(net)}`;
      } else if (b.dataset.act === 'cancel') {
        body = { action: 'close', ticket }; verb = 'Cancelling';
        question = `Cancel pending order #${ticket} ${LIVE_TYPES[o.type]} ${o.lots.toFixed(2)} ${o.symbol} at ${fix(o.openPrice, d)}?`;
      } else {
        const sl = $('[data-f=sl]', box).value, tp = $('[data-f=tp]', box).value;
        body = { action: 'modify', ticket, sl, tp }; verb = 'Updating';
        question = `Change #${ticket} ${o.symbol}:\n\nStop loss: ${o.sl > 0 ? fix(o.sl, d) : 'none'} → ${sl || 'none'}\nTake profit: ${o.tp > 0 ? fix(o.tp, d) : 'none'} → ${tp || 'none'}`;
      }
      if (!confirm(question)) return;
      busy = true;
      document.activeElement?.blur();
      const say = (text, st) => { status.set(ticket, { text, st }); const p = $('.order-status', box); if (p) { p.textContent = text; p.className = 'order-status ' + st; } };
      await sendToMt4(body, verb, say);
      busy = false;
      render();
    });
  }

  let lim = null, limAt = 0, prop = null; // max trades per day and funded account, checked every 5 s
  async function update() {
    if (Date.now() - limAt > 5000) { limAt = Date.now(); [lim, prop] = await Promise.all([api('/limits').catch(() => lim), api('/prop').catch(() => prop)]); }
    lv = await api('/mt4/live');
    if (!lv.connected) return render();
    const now = new Set(lv.orders.filter(o => o.type <= 1).map(o => o.ticket));
    for (const o of lv.orders.filter(o => o.type <= 1)) {
      const h = liveHistory.get(o.ticket) || [];
      if (h.at(-1) !== o.price || h.length < 2) h.push(o.price);
      if (h.length > 600) h.shift();
      liveHistory.set(o.ticket, h);
    }
    if (known) {
      for (const t of known.keys()) if (!now.has(t)) {
        const o = known.get(t);
        const net = o.profit + (o.swap || 0) + (o.commission || 0);
        closedNow.unshift({ ...o, net, jid: null, seenAt: Date.now() });
        liveHistory.delete(t);
        toast(`${o.symbol} #${t} closed · ${fmtMoney(net)}`, net < 0);
      }
    }
    known = new Map(lv.orders.filter(o => o.type <= 1).map(o => [o.ticket, o]));
    // link closed trades to the journal once the EA has saved them (check every 5 s, for up to 2 minutes)
    if (closedNow.some(c => !c.jid && Date.now() - c.seenAt < 120000) && Date.now() - journalAt > 5000) {
      journalAt = Date.now();
      journal = await api('/trades');
      for (const c of closedNow) c.jid ||= journalId(c.ticket) || null;
    }
    render();
  }

  render();
  await update().catch(() => {});
  const timer = setInterval(() => update().catch(() => {}), 1000);
  onLeave(() => clearInterval(timer));
}

// How to connect MT4 for live trades (also shown on the Live page while MT4 isn't sending).
function connectHelp(st) {
  return `<h2>Connect MetaTrader to see your trades live</h2>
    <ol class="steps">
      <li>Download the EA for your platform: <a class="btn primary" href="/api/mt4/ea">MT4: GoldbookSync.mq4</a> <a class="btn primary" href="/api/mt5/ea">MT5: GoldbookSync.mq5</a> <small class="muted">(both already contain your key)</small></li>
      <li><b>File → Open Data Folder</b> → open <code>MQL4\\Experts</code> (MT4) or <code>MQL5\\Experts</code> (MT5) and put the file there, replacing any old GoldbookSync.</li>
      <li>In the <b>Navigator</b> (Ctrl+N), right-click <b>Expert Advisors → Refresh</b>.</li>
      <li><b>Tools → Options → Expert Advisors</b>: tick <b>Allow WebRequest for listed URL</b> and make sure <code>${esc(st.mt4Url || 'http://127.0.0.1')}</code> is in the list (no port number).</li>
      <li>If GoldbookSync is already on a chart, remove it first (right-click the chart → <b>Expert Advisors → Remove</b>). Then drag <b>GoldbookSync</b> from the Navigator onto <b>one</b> chart and press <b>OK</b>.</li>
      <li>Check the chart's top-right corner shows <b>GoldbookSync</b> with a smiley face. Then open any trade — it appears here within a second.</li>
    </ol>
    <p class="muted">Keep MetaTrader running (minimised is fine) and Goldbook open. The EA only reads your trades unless you set its input <b>InpAllowTrading</b> to true. If nothing shows, look at the <b>Experts</b> tab (bottom panel) for a GoldbookSync message.</p>`;
}
