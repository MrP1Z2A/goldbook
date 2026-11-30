'use strict';
/* Trade page: position size calculator + order ticket + open positions, executed by the
   GoldbookSync EA in MT4. Uses helpers from app.js ($, api, esc, fmtMoney, toast, onLeave, view, pref). */

const ORDER_TYPES = { 0: 'Buy', 1: 'Sell', 2: 'Buy limit', 3: 'Sell limit', 4: 'Buy stop', 5: 'Sell stop' };
const FALLBACK_SYMBOLS = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD'];

// Contract details when MT4 isn't connected: standard sizes, USD account assumed. MT4's own values
// (your broker's real contract size and tick value) replace these as soon as the EA reports.
function fallbackSpec(name, price) {
  const n = String(name).toUpperCase().replace(/[^A-Z]/g, '');
  const base = { name, minLot: 0.01, maxLot: 100, lotStep: 0.01, estimated: true };
  if (n.startsWith('XAU')) return { ...base, digits: 2, point: 0.01, tickSize: 0.01, tickValue: 1, contract: 100 };
  if (n.startsWith('XAG')) return { ...base, digits: 3, point: 0.001, tickSize: 0.001, tickValue: 5, contract: 5000 };
  const b = n.slice(0, 3), q = n.slice(3, 6);
  const jpy = q === 'JPY', tickSize = jpy ? 0.001 : 0.00001, digits = jpy ? 3 : 5;
  if (q === 'USD') return { ...base, digits, point: tickSize, tickSize, tickValue: 100000 * tickSize, contract: 100000 };
  if (b === 'USD' && price > 0) return { ...base, digits, point: tickSize, tickSize, tickValue: 100000 * tickSize / price, contract: 100000 };
  return null; // crosses need MT4's conversion rate
}

const isMetal = name => /^(XAU|XAG|GOLD|SILVER)/i.test(name);
const pipSize = s => (isMetal(s.name) ? null : s.digits === 3 || s.digits === 5 ? s.point * 10 : s.point);
const fix = (v, d) => (v == null || !Number.isFinite(v) ? '' : Number(v).toFixed(d));
const money = (v, cur) => (v == null || !Number.isFinite(v) ? '—' : Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur ? ' ' + cur : ''));

// The calculation itself. Returns everything the page shows.
function sizePosition({ spec, side, entry, sl, tp, riskMoney, balance }) {
  const out = { problems: [] };
  if (!spec) { out.problems.push('Connect MT4 to size this symbol (it needs your broker\'s conversion rate).'); return out; }
  if (!(entry > 0)) { out.problems.push('Enter the entry price.'); return out; }
  if (!(sl > 0)) { out.problems.push('Enter the stop loss price.'); return out; }
  const dir = side === 'buy' ? 1 : -1;
  if ((entry - sl) * dir <= 0) { out.problems.push(`For a ${side}, the stop loss must be ${side === 'buy' ? 'below' : 'above'} the entry.`); return out; }
  if (tp > 0 && (tp - entry) * dir <= 0) out.problems.push(`For a ${side}, the take profit must be ${side === 'buy' ? 'above' : 'below'} the entry.`);
  if (!(riskMoney > 0)) { out.problems.push('Enter how much you want to risk.'); return out; }

  const perPrice = spec.tickValue / spec.tickSize;        // money per 1.0 price move, per 1 lot
  out.distance = Math.abs(entry - sl);
  out.points = Math.round(out.distance / spec.point);
  const pip = pipSize(spec);
  out.pips = pip ? out.distance / pip : null;
  out.riskPerLot = out.distance * perPrice;
  const raw = riskMoney / out.riskPerLot;
  const step = spec.lotStep || 0.01;
  let lots = Math.floor(raw / step + 1e-9) * step;
  lots = Math.min(lots, spec.maxLot || Infinity);
  out.rawLots = raw;
  out.lots = Number(lots.toFixed(2));
  if (out.lots < spec.minLot) {
    out.problems.push(`Your risk is too small for this stop: even the minimum ${spec.minLot} lots would risk ${money(spec.minLot * out.riskPerLot)}. Risk more or use a tighter stop.`);
    out.lots = 0;
  }
  out.risk = out.lots * out.riskPerLot;
  out.riskPct = balance > 0 ? (out.risk / balance) * 100 : null;
  if (tp > 0 && (tp - entry) * dir > 0) { out.reward = Math.abs(tp - entry) * perPrice * out.lots; out.rr = Math.abs(tp - entry) / out.distance; }
  if (spec.margin > 0) out.margin = spec.margin * out.lots;
  out.perPoint = perPrice * spec.point * out.lots;
  return out;
}

async function tradeView() {
  let lv = await api('/mt4/live');
  const st = await getSettings();
  const state = {
    symbol: pref('gb-calc-symbol') || '', side: pref('gb-calc-side') || 'buy', kind: 'market',
    riskPct: Number(pref('gb-calc-riskpct')) || 1, riskMoney: null, lastEdited: 'pct',
    entry: null, sl: null, tp: null, manualBalance: Number(pref('gb-calc-balance')) || null, busy: false,
  };

  const symbols = () => (lv.connected && lv.symbols.length ? lv.symbols : FALLBACK_SYMBOLS.map(name => ({ name })));
  const pickDefault = () => {
    const names = symbols().map(s => s.name);
    if (names.includes(state.symbol)) return;
    state.symbol = names.find(n => /XAU|GOLD/i.test(n)) || names[0];
  };
  pickDefault();
  const liveSym = () => (lv.connected ? lv.symbols.find(s => s.name === state.symbol) : null);
  const spec = () => liveSym() || fallbackSpec(state.symbol, state.entry);
  const balance = () => (lv.connected ? lv.account.balance : state.manualBalance);
  const currency = () => (lv.connected ? lv.account.currency : 'USD');
  const marketPrice = () => { const s = liveSym(); return s ? (state.side === 'buy' ? s.ask : s.bid) : null; };
  const typeCode = () => ({ market: 0, limit: 2, stop: 4 }[state.kind] + (state.side === 'sell' ? 1 : 0));

  view.innerHTML = `
    <div class="page-head"><h1>Trade</h1><span id="mt4state" class="status"></span></div>
    <section class="grid2 trade-grid">
      <div class="card">
        <div class="card-head"><h2>Position size</h2><span class="muted" id="specnote"></span></div>
        <div class="seg" id="side"><button data-v="buy" class="buy">Buy</button><button data-v="sell" class="sell">Sell</button></div>
        <div class="row2">
          <label>Symbol<select id="sym"></select></label>
          <label>Order<select id="kind"><option value="market">Market (now)</option><option value="limit">Limit</option><option value="stop">Stop</option></select></label>
        </div>
        <div class="row3">
          <label>Entry price<input id="entry" type="number" step="any" inputmode="decimal"></label>
          <label>Stop loss<input id="sl" type="number" step="any" inputmode="decimal"></label>
          <label>Take profit <small class="muted">optional</small><input id="tp" type="number" step="any" inputmode="decimal"></label>
        </div>
        <div class="row3">
          <label>Risk %<input id="riskpct" type="number" step="any" min="0" inputmode="decimal"></label>
          <label>Risk amount <span id="cur1"></span><input id="riskmoney" type="number" step="any" min="0" inputmode="decimal"></label>
          <label>Balance <span id="cur2"></span><input id="balance" type="number" step="any" min="0" inputmode="decimal"></label>
        </div>
        <div id="calc" class="calc"></div>
      </div>

      <div class="card">
        <h2>Order</h2>
        <div id="ticket"></div>
        <div id="orderstatus" class="order-status" role="status"></div>
      </div>
    </section>
    <section class="card"><div class="card-head"><h2>Open positions & orders</h2><span class="muted" id="floating"></span></div><div id="positions"></div></section>`;

  const el = id => $('#' + id);
  const fillSymbols = () => {
    const names = symbols().map(s => s.name);
    const html = names.map(n => `<option${n === state.symbol ? ' selected' : ''}>${esc(n)}</option>`).join('');
    if (el('sym').dataset.list !== names.join()) { el('sym').innerHTML = html; el('sym').dataset.list = names.join(); }
  };
  const setSide = v => { state.side = v; pref('gb-calc-side', v); $$('#side button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); };

  // ---- render calculator, ticket and status ----
  function render() {
    const s = spec(), cur = currency(), bal = balance();
    if (state.kind === 'market') { const p = marketPrice(); if (p) state.entry = p; }
    el('entry').readOnly = state.kind === 'market' && !!marketPrice();
    if (document.activeElement !== el('entry') && state.entry) el('entry').value = fix(state.entry, s?.digits ?? 5);
    el('cur1').textContent = el('cur2').textContent = cur ? `(${cur})` : '';
    el('balance').readOnly = !!lv.connected;
    if (document.activeElement !== el('balance')) el('balance').value = bal ?? '';
    // keep % and amount in step with each other and the balance
    if (state.lastEdited === 'pct') state.riskMoney = bal > 0 ? Math.round(bal * state.riskPct) / 100 : state.riskMoney;
    else if (bal > 0) state.riskPct = (state.riskMoney / bal) * 100;
    if (document.activeElement !== el('riskpct')) el('riskpct').value = state.riskPct != null ? +state.riskPct.toFixed(2) : '';
    if (document.activeElement !== el('riskmoney')) el('riskmoney').value = state.riskMoney != null ? +state.riskMoney.toFixed(2) : '';

    el('specnote').textContent = !s ? '' : s.estimated ? 'standard contract sizes — connect MT4 for your broker\'s exact values'
      : `${s.name}: 1 lot = ${s.contract.toLocaleString()} · ${money(s.tickValue / s.tickSize * s.point, cur)} per point per lot`;

    const r = sizePosition({ spec: s, side: state.side, entry: state.entry, sl: state.sl, tp: state.tp, riskMoney: state.riskMoney, balance: bal });
    state.result = r;
    const d = s?.digits ?? 5;
    el('calc').innerHTML = r.lots ? `
      <div class="calc-main"><span>Position size</span><b>${r.lots.toFixed(2)} lots</b></div>
      <div class="calc-grid">
        <div><span>Stop distance</span><b>${fix(r.distance, d)}</b><small>${r.pips != null ? r.pips.toFixed(1) + ' pips · ' : ''}${r.points} points</small></div>
        <div><span>You risk</span><b class="neg">${money(r.risk, cur)}</b><small>${r.riskPct != null ? r.riskPct.toFixed(2) + '% of balance' : ''}</small></div>
        <div><span>Reward at TP</span><b class="pos">${r.reward != null ? money(r.reward, cur) : '—'}</b><small>${r.rr != null ? 'R:R 1 : ' + r.rr.toFixed(2) : 'no take profit'}</small></div>
        <div><span>Margin needed</span><b>${r.margin != null ? money(r.margin, cur) : '—'}</b><small>${money(r.perPoint, cur)} per point</small></div>
      </div>
      ${r.lots < r.rawLots - 1e-9 ? `<p class="muted small">Rounded down from ${r.rawLots.toFixed(3)} lots to the broker's lot step, so you risk a little less than asked. Commission isn't included.</p>` : '<p class="muted small">Commission isn\'t included.</p>'}
      ${r.problems.length ? `<p class="warn">${esc(r.problems.join(' '))}</p>` : ''}`
      : `<p class="muted">${esc(r.problems.join(' ') || 'Fill in the entry, stop loss and risk.')}</p>`;

    // order ticket
    const canTrade = lv.connected && lv.account.allowTrading && lv.account.tradeAllowed && liveSym();
    const label = `${ORDER_TYPES[typeCode()]} ${r.lots ? r.lots.toFixed(2) : '—'} ${state.symbol}`;
    el('ticket').innerHTML = `
      <dl class="ticket">
        <dt>Order</dt><dd>${esc(ORDER_TYPES[typeCode()])}${state.kind === 'market' ? ' at market' : ' at ' + fix(state.entry, d)}</dd>
        <dt>Lots</dt><dd>${r.lots ? r.lots.toFixed(2) : '—'}</dd>
        <dt>Stop loss</dt><dd>${state.sl ? fix(state.sl, d) : '—'}</dd>
        <dt>Take profit</dt><dd>${state.tp ? fix(state.tp, d) : '—'}</dd>
        ${liveSym() ? `<dt>Price now</dt><dd>${fix(liveSym().bid, d)} / ${fix(liveSym().ask, d)} <small class="muted">bid / ask</small></dd>` : ''}
      </dl>
      <button class="btn big-btn ${state.side}" id="send" ${canTrade && r.lots && !r.problems.length && !state.busy ? '' : 'disabled'}>${esc(label)}</button>
      <p class="muted small">${!lv.connected ? 'Start MT4 with the GoldbookSync EA to place orders from here. The calculator works without it.'
        : !lv.account.allowTrading ? 'Placing orders is switched off. In MT4, open the GoldbookSync EA settings → Inputs and set <b>InpAllowTrading</b> to <b>true</b>.'
        : !lv.account.tradeAllowed ? 'MT4 is blocking trades: switch <b>AutoTrading</b> on and tick <b>Allow live trading</b> in the GoldbookSync settings.'
        : !liveSym() ? 'This symbol is not in MT4\'s Market Watch.'
        : 'You\'ll be asked to confirm. The order goes to MT4 straight away.'}</p>`;
    const send = el('send');
    if (send) send.onclick = placeOrder;

    // connection status
    const a = lv.account;
    el('mt4state').className = 'status' + (lv.connected ? ' ok' : '');
    el('mt4state').innerHTML = lv.connected
      ? `MT4 #${esc(a.number)} · balance ${money(a.balance, a.currency)} · equity ${money(a.equity, a.currency)} · free margin ${money(a.freeMargin, a.currency)}${a.allowTrading ? '' : ' · <b>trading off</b>'}`
      : 'MT4 not connected';
    renderPositions();
  }

  // ---- open positions ----
  let posKey = '';
  function renderPositions() {
    const box = el('positions');
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // don't wipe an edit in progress
    const orders = lv.connected ? lv.orders : [];
    const key = JSON.stringify(orders);
    const float = orders.filter(o => o.type <= 1).reduce((a, o) => a + o.profit, 0);
    el('floating').innerHTML = orders.some(o => o.type <= 1) ? `Floating <b class="${cls(float)}">${fmtMoney(float)}</b>` : '';
    if (key === posKey) return;
    posKey = key;
    if (!lv.connected) { box.innerHTML = '<p class="muted">Shown when MT4 is connected.</p>'; return; }
    if (!orders.length) { box.innerHTML = '<p class="muted">Nothing open.</p>'; return; }
    box.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Ticket</th><th>Symbol</th><th>Type</th><th>Lots</th><th>Open</th><th>Stop loss</th><th>Take profit</th><th class="r">P/L</th><th></th></tr></thead><tbody>
      ${orders.map(o => {
        const d = lv.symbols.find(s => s.name === o.symbol)?.digits ?? 5;
        return `<tr data-ticket="${o.ticket}">
          <td>#${o.ticket}</td><td><b>${esc(o.symbol)}</b></td>
          <td><span class="badge ${o.type % 2 ? 'sell' : 'buy'}">${esc(ORDER_TYPES[o.type])}</span></td>
          <td>${o.lots.toFixed(2)}</td><td>${fix(o.openPrice, d)}</td>
          <td><input class="mini" data-f="sl" type="number" step="any" value="${o.sl ? fix(o.sl, d) : ''}" placeholder="none" aria-label="Stop loss for #${o.ticket}"></td>
          <td><input class="mini" data-f="tp" type="number" step="any" value="${o.tp ? fix(o.tp, d) : ''}" placeholder="none" aria-label="Take profit for #${o.ticket}"></td>
          <td class="r ${o.type <= 1 ? cls(o.profit) : ''}">${o.type <= 1 ? fmtMoney(o.profit) : '<span class="muted">pending</span>'}</td>
          <td class="row-actions"><button class="btn sm" data-act="modify">Save SL/TP</button>
            <button class="btn sm danger" data-act="close">${o.type <= 1 ? 'Close' : 'Cancel'}</button></td></tr>`;
      }).join('')}</tbody></table></div>`;
    $$('[data-act]', box).forEach(b => b.onclick = () => {
      const row = b.closest('tr'), o = lv.orders.find(x => x.ticket === Number(row.dataset.ticket));
      if (!o) return;
      if (b.dataset.act === 'close') {
        const what = o.type <= 1 ? `Close #${o.ticket} ${ORDER_TYPES[o.type]} ${o.lots.toFixed(2)} ${o.symbol} at market (P/L now ${fmtMoney(o.profit)})?` : `Cancel pending order #${o.ticket} ${ORDER_TYPES[o.type]} ${o.symbol}?`;
        if (confirm(what)) submit({ action: 'close', ticket: o.ticket }, o.type <= 1 ? 'Closing' : 'Cancelling');
      } else {
        const sl = $('[data-f=sl]', row).value, tp = $('[data-f=tp]', row).value;
        if (confirm(`Set #${o.ticket} ${o.symbol} stop loss to ${sl || 'none'} and take profit to ${tp || 'none'}?`)) submit({ action: 'modify', ticket: o.ticket, sl, tp }, 'Updating');
      }
    });
  }

  // ---- sending to MT4 ----
  async function submit(body, verb) {
    const status = el('orderstatus');
    state.busy = true; render();
    status.className = 'order-status'; status.textContent = `${verb}… waiting for MT4`;
    try {
      const { id } = await api('/mt4/order', { body });
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 500));
        const c = await api('/mt4/order/' + id);
        if (['done', 'failed', 'expired'].includes(c.status)) {
          const ok = c.status === 'done';
          status.className = 'order-status ' + (ok ? 'ok' : 'bad');
          status.textContent = ok ? `Done${c.resultTicket ? ' — ticket #' + c.resultTicket : ''}.${c.message ? ' ' + c.message : ''}` : `Not done: ${c.message || c.status}`;
          toast(ok ? 'MT4: done' : 'MT4: ' + (c.message || c.status), !ok);
          return;
        }
      }
      status.className = 'order-status bad';
      status.textContent = 'No answer from MT4 yet. Check MT4\'s Trade tab before trying again, so you don\'t place it twice.';
    } catch (e) {
      status.className = 'order-status bad'; status.textContent = e.message; toast(e.message, true);
    } finally { state.busy = false; render(); }
  }

  function placeOrder() {
    const r = state.result, s = spec(), d = s.digits;
    const lines = [
      `${ORDER_TYPES[typeCode()]} ${r.lots.toFixed(2)} lots ${state.symbol}${state.kind === 'market' ? ' at market (about ' + fix(marketPrice(), d) + ')' : ' at ' + fix(state.entry, d)}`,
      `Stop loss ${fix(state.sl, d)} — risk ${money(r.risk, currency())}${r.riskPct != null ? ' (' + r.riskPct.toFixed(2) + '%)' : ''}`,
      state.tp ? `Take profit ${fix(state.tp, d)}${r.reward != null ? ' — reward ' + money(r.reward, currency()) : ''}` : 'No take profit',
      `Account #${lv.account.number} (${lv.account.server})`,
    ];
    if (!confirm('Send this order to MT4?\n\n' + lines.join('\n'))) return;
    submit({ action: 'open', symbol: state.symbol, type: typeCode(), lots: r.lots, price: state.kind === 'market' ? 0 : state.entry, sl: state.sl, tp: state.tp || 0 }, 'Sending order');
  }

  // ---- inputs ----
  const numIn = v => (v === '' ? null : Number(v));
  fillSymbols(); setSide(state.side);
  el('kind').value = state.kind;
  el('sl').value = ''; el('tp').value = '';
  el('sym').onchange = e => { state.symbol = e.target.value; pref('gb-calc-symbol', state.symbol); state.entry = null; state.sl = state.tp = null; el('sl').value = el('tp').value = ''; render(); };
  $$('#side button').forEach(b => b.onclick = () => { setSide(b.dataset.v); render(); });
  el('kind').onchange = e => { state.kind = e.target.value; render(); };
  el('entry').oninput = e => { state.entry = numIn(e.target.value); render(); };
  el('sl').oninput = e => { state.sl = numIn(e.target.value); render(); };
  el('tp').oninput = e => { state.tp = numIn(e.target.value); render(); };
  el('riskpct').oninput = e => { state.riskPct = numIn(e.target.value); state.lastEdited = 'pct'; pref('gb-calc-riskpct', e.target.value); render(); };
  el('riskmoney').oninput = e => { state.riskMoney = numIn(e.target.value); state.lastEdited = 'money'; render(); };
  el('balance').oninput = e => { state.manualBalance = numIn(e.target.value); pref('gb-calc-balance', e.target.value); render(); };
  render();

  // live prices, account and positions every second
  const timer = setInterval(async () => {
    try { lv = await api('/mt4/live'); fillSymbols(); pickDefault(); render(); } catch { /* server restarting */ }
  }, 1000);
  onLeave(() => clearInterval(timer));
}
