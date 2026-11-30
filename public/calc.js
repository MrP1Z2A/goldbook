'use strict';
/* Calculator page: position size for gold and currency pairs. Uses your broker's contract details
   from MT4 when the GoldbookSync EA is running. Helpers from app.js ($, $$, api, esc, onLeave, view, pref). */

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

async function calcView() {
  let lv = await api('/mt4/live');
  const state = {
    symbol: pref('gb-calc-symbol') || '', side: pref('gb-calc-side') || 'buy',
    riskPct: Number(pref('gb-calc-riskpct')) || 1, riskMoney: null, lastEdited: 'pct',
    entry: null, sl: null, tp: null, manualBalance: Number(pref('gb-calc-balance')) || null,
  };

  const symbols = () => (lv.connected && lv.symbols.length ? lv.symbols : FALLBACK_SYMBOLS.map(name => ({ name })));
  const pickDefault = () => {
    const names = symbols().map(s => s.name);
    if (!names.includes(state.symbol)) state.symbol = names.find(n => /XAU|GOLD/i.test(n)) || names[0];
  };
  pickDefault();
  const liveSym = () => (lv.connected ? lv.symbols.find(s => s.name === state.symbol) : null);
  const spec = () => liveSym() || fallbackSpec(state.symbol, state.entry);
  const balance = () => (lv.connected ? lv.account.balance : state.manualBalance);
  const currency = () => (lv.connected ? lv.account.currency : 'USD');
  const priceNow = () => { const s = liveSym(); return s ? (state.side === 'buy' ? s.ask : s.bid) : null; };

  view.innerHTML = `
    <div class="page-head"><h1>Position size</h1><span id="mt4state" class="status"></span></div>
    <section class="card calc-card">
      <div class="card-head"><h2>Calculator</h2><span class="muted" id="specnote"></span></div>
      <div class="seg" id="side"><button data-v="buy" class="buy">Buy</button><button data-v="sell" class="sell">Sell</button></div>
      <div class="row2">
        <label>Symbol<select id="sym"></select></label>
        <label>Balance <span id="cur2"></span><input id="balance" type="number" step="any" min="0" inputmode="decimal"></label>
      </div>
      <div class="row3">
        <label>Entry price<input id="entry" type="number" step="any" inputmode="decimal"></label>
        <label>Stop loss price<input id="sl" type="number" step="any" inputmode="decimal"></label>
        <label>Take profit price <small class="muted">optional</small><input id="tp" type="number" step="any" inputmode="decimal"></label>
      </div>
      <p class="small"><button class="btn sm" id="usenow" hidden>Use price now</button></p>
      <div class="row2">
        <label>Risk %<input id="riskpct" type="number" step="any" min="0" inputmode="decimal"></label>
        <label>Risk amount <span id="cur1"></span><input id="riskmoney" type="number" step="any" min="0" inputmode="decimal"></label>
      </div>
      <div id="calc" class="calc"></div>
    </section>`;

  const el = id => $('#' + id);
  const fillSymbols = () => {
    const names = symbols().map(s => s.name);
    if (el('sym').dataset.list === names.join()) return;
    el('sym').innerHTML = names.map(n => `<option${n === state.symbol ? ' selected' : ''}>${esc(n)}</option>`).join('');
    el('sym').dataset.list = names.join();
  };
  const setSide = v => { state.side = v; pref('gb-calc-side', v); $$('#side button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); };

  function render() {
    const s = spec(), cur = currency(), bal = balance(), d = s?.digits ?? 5;
    el('cur1').textContent = el('cur2').textContent = cur ? `(${cur})` : '';
    el('balance').readOnly = !!lv.connected;
    if (document.activeElement !== el('balance')) el('balance').value = bal ?? '';
    el('usenow').hidden = !priceNow();
    // keep % and amount in step with each other and the balance
    if (state.lastEdited === 'pct') state.riskMoney = bal > 0 && state.riskPct != null ? Math.round(bal * state.riskPct) / 100 : state.riskMoney;
    else if (bal > 0 && state.riskMoney != null) state.riskPct = (state.riskMoney / bal) * 100;
    if (document.activeElement !== el('riskpct')) el('riskpct').value = state.riskPct != null ? +state.riskPct.toFixed(2) : '';
    if (document.activeElement !== el('riskmoney')) el('riskmoney').value = state.riskMoney != null ? +state.riskMoney.toFixed(2) : '';

    el('specnote').textContent = !s ? '' : s.estimated ? 'standard contract sizes — start MT4 with the GoldbookSync EA for your broker\'s exact values'
      : `${s.name}: 1 lot = ${s.contract.toLocaleString()} · ${money(s.tickValue / s.tickSize * s.point, cur)} per point per lot`;

    const r = sizePosition({ spec: s, side: state.side, entry: state.entry, sl: state.sl, tp: state.tp, riskMoney: state.riskMoney, balance: bal });
    el('calc').innerHTML = r.lots ? `
      <div class="calc-main"><span>Position size</span><b>${r.lots.toFixed(2)} lots</b></div>
      <div class="calc-grid">
        <div><span>Stop distance</span><b>${fix(r.distance, d)}</b><small>${r.pips != null ? r.pips.toFixed(1) + ' pips · ' : ''}${r.points} points</small></div>
        <div><span>You risk</span><b class="neg">${money(r.risk, cur)}</b><small>${r.riskPct != null ? r.riskPct.toFixed(2) + '% of balance' : ''}</small></div>
        <div><span>Reward at take profit</span><b class="pos">${r.reward != null ? money(r.reward, cur) : '—'}</b><small>${r.rr != null ? 'R:R 1 : ' + r.rr.toFixed(2) : 'no take profit'}</small></div>
        <div><span>Margin needed</span><b>${r.margin != null ? money(r.margin, cur) : '—'}</b><small>${money(r.perPoint, cur)} per point</small></div>
      </div>
      <p class="muted small">${r.lots < r.rawLots - 1e-9 ? `Rounded down from ${r.rawLots.toFixed(3)} lots to the lot step, so you risk a little less than asked. ` : ''}Commission isn't included.</p>
      ${r.problems.length ? `<p class="warn">${esc(r.problems.join(' '))}</p>` : ''}`
      : `<p class="muted">${esc(r.problems.join(' ') || 'Fill in the entry, stop loss and risk.')}</p>`;

    const a = lv.account;
    el('mt4state').className = 'status' + (lv.connected ? ' ok' : '');
    el('mt4state').textContent = lv.connected ? `MT4 #${a.number} · balance ${money(a.balance, a.currency)}` : 'MT4 not connected — using standard contract sizes';
  }

  const numIn = v => (v === '' ? null : Number(v));
  fillSymbols(); setSide(state.side);
  el('sym').onchange = e => { state.symbol = e.target.value; pref('gb-calc-symbol', state.symbol); state.entry = state.sl = state.tp = null; el('entry').value = el('sl').value = el('tp').value = ''; render(); };
  $$('#side button').forEach(b => b.onclick = () => { setSide(b.dataset.v); render(); });
  el('usenow').onclick = () => { state.entry = priceNow(); el('entry').value = fix(state.entry, spec()?.digits ?? 5); render(); };
  el('entry').oninput = e => { state.entry = numIn(e.target.value); render(); };
  el('sl').oninput = e => { state.sl = numIn(e.target.value); render(); };
  el('tp').oninput = e => { state.tp = numIn(e.target.value); render(); };
  el('riskpct').oninput = e => { state.riskPct = numIn(e.target.value); state.lastEdited = 'pct'; pref('gb-calc-riskpct', e.target.value); render(); };
  el('riskmoney').oninput = e => { state.riskMoney = numIn(e.target.value); state.lastEdited = 'money'; render(); };
  el('balance').oninput = e => { state.manualBalance = numIn(e.target.value); pref('gb-calc-balance', e.target.value); render(); };
  render();

  // Your broker's contract details, price and balance from MT4, refreshed every few seconds.
  const timer = setInterval(async () => {
    try { lv = await api('/mt4/live'); fillSymbols(); pickDefault(); render(); } catch { /* server restarting */ }
  }, 3000);
  onLeave(() => clearInterval(timer));
}

