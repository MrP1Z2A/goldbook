'use strict';
/* Calculator page: position size for gold and currency pairs. Uses your broker's contract details
   from MT4 when the GoldbookSync EA is running. Helpers from app.js ($, $$, api, esc, onLeave, view, pref). */

const FALLBACK_SYMBOLS = ['XAUUSD', 'GBPJPY', 'EURUSD', 'GBPUSD', 'USDJPY', 'EURJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD'];
const symKey = name => String(name).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6); // "GBPJPY.m" -> "GBPJPY"
// Yen crosses (GBPJPY, EURJPY…) make their profit in yen, so a USD account needs the USDJPY price to convert it.
const needsUsdJpy = name => { const n = symKey(name); return n.length === 6 && n.slice(3) === 'JPY' && n.slice(0, 3) !== 'USD'; };

// Contract details when MT4 isn't sending this symbol: standard sizes, USD account assumed. MT4's own
// values (your broker's real contract size and tick value) replace these as soon as the EA reports it.
// usdJpy: the USDJPY price, needed for yen crosses such as GBPJPY.
function fallbackSpec(name, price, usdJpy) {
  const n = symKey(name);
  const base = { name, minLot: 0.01, maxLot: 100, lotStep: 0.01, estimated: true };
  if (n.startsWith('XAU')) return { ...base, digits: 2, point: 0.01, tickSize: 0.01, tickValue: 1, contract: 100 };
  if (n.startsWith('XAG')) return { ...base, digits: 3, point: 0.001, tickSize: 0.001, tickValue: 5, contract: 5000 };
  const b = n.slice(0, 3), q = n.slice(3, 6);
  const jpy = q === 'JPY', tickSize = jpy ? 0.001 : 0.00001, digits = jpy ? 3 : 5;
  if (q === 'USD') return { ...base, digits, point: tickSize, tickSize, tickValue: 100000 * tickSize, contract: 100000 };
  if (b === 'USD' && price > 0) return { ...base, digits, point: tickSize, tickSize, tickValue: 100000 * tickSize / price, contract: 100000 };
  // GBPJPY etc.: 1 lot = 100,000 GBP; one 0.001 tick = 100 yen = 100 / USDJPY dollars.
  if (jpy && usdJpy > 0) return { ...base, digits, point: tickSize, tickSize, tickValue: 100000 * tickSize / usdJpy, contract: 100000 };
  return null; // other crosses need MT4's conversion rate
}

const isMetal = name => /^(XAU|XAG|GOLD|SILVER)/i.test(name);
const pipSize = s => (isMetal(s.name) ? null : s.digits === 3 || s.digits === 5 ? s.point * 10 : s.point);
const fix = (v, d) => (v == null || !Number.isFinite(v) ? '' : Number(v).toFixed(d));
const money = (v, cur) => (v == null || !Number.isFinite(v) ? '—' : Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur ? ' ' + cur : ''));

// The calculation itself. Returns everything the page shows.
function sizePosition({ spec, side, entry, sl, tp, riskMoney, balance }) {
  const out = { problems: [] };
  if (!(entry > 0)) { out.problems.push('Enter the entry price.'); return out; }
  if (!spec) { out.problems.push('Enter the USDJPY price above, or add this symbol to MT4\'s Market Watch, so the yen value can be converted.'); return out; }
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

// ---------- orders to MetaTrader (used by the Calculator and Live pages) ----------
// 'MT4' or 'MT5' for the platform that's sending, 'MetaTrader' when none is.
const mtName = lv => (lv?.connected ? (lv.platform === 'mt5' ? 'MT5' : 'MT4') : 'MetaTrader');
const ORDER_TYPES = { 0: 'Buy', 1: 'Sell', 2: 'Buy limit', 3: 'Sell limit', 4: 'Buy stop', 5: 'Sell stop' };

// Why orders can't be sent right now, or '' if they can.
function tradingBlocked(lv) {
  if (!lv?.connected) return 'Start MT4 or MT5 with the GoldbookSync EA to place orders from here.';
  if (lv.account.allowTrading === undefined) return `Placing orders needs GoldbookSync 1.30 or later: download it from Connect and replace the old one in ${mtName(lv)}.`;
  if (!lv.account.allowTrading) return `Placing orders is switched off. In ${mtName(lv)}, open the GoldbookSync settings → Inputs and set InpAllowTrading to true.`;
  if (!lv.account.tradeAllowed) return lv.platform === 'mt5' ? 'MT5 is blocking trades: switch the Algo Trading button on and tick "Allow Algo Trading" in the GoldbookSync settings.' : 'MT4 is blocking trades: switch AutoTrading on and tick "Allow live trading" in the GoldbookSync settings.';
  return '';
}

// Sends an order to MT4 and waits for MT4's answer. `say(text, state)` shows progress (state: '', 'ok', 'bad').
async function sendToMt4(body, verb, say) {
  say(`${verb}… waiting for MetaTrader`, '');
  try {
    const { id } = await api('/mt4/order', { body });
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      const c = await api('/mt4/order/' + id);
      if (['done', 'failed', 'expired'].includes(c.status)) {
        const ok = c.status === 'done';
        say(ok ? `Done${c.resultTicket ? ' — ticket #' + c.resultTicket : ''}.${c.message ? ' ' + c.message : ''}` : `Not done: ${c.message || c.status}`, ok ? 'ok' : 'bad');
        toast(ok ? 'MetaTrader: done' : 'MetaTrader: ' + (c.message || c.status), !ok);
        return ok;
      }
    }
    say('No answer from MetaTrader yet. Check its Trade tab before trying again, so you don\'t do it twice.', 'bad');
  } catch (e) { say(e.message, 'bad'); toast(e.message, true); }
  return false;
}

async function calcView() {
  let lv = await api('/mt4/live');
  let lim = await api('/limits').catch(() => null); // max trades per day
  let prop = await api('/prop').catch(() => null); // funded account guard rails
  const mind = await api('/mind').then(m => m.settings).catch(() => null); // pre-trade meditation length
  const state = {
    symbol: pref('gb-calc-symbol') || '', side: pref('gb-calc-side') || 'buy', kind: 'market', busy: false,
    riskPct: Number(pref('gb-calc-riskpct')) || 1, riskMoney: null, lastEdited: 'pct',
    entry: null, sl: null, tp: null, manualBalance: Number(pref('gb-calc-balance')) || null,
    usdJpy: Number(pref('gb-calc-usdjpy')) || null,
  };

  // MT4's Market Watch symbols first, then the standard list for anything MT4 isn't sending (e.g. GBPJPY).
  const symbols = () => {
    const liveList = lv.connected ? lv.symbols : [];
    const have = new Set(liveList.map(s => symKey(s.name)));
    return [...liveList, ...FALLBACK_SYMBOLS.filter(n => !have.has(n)).map(name => ({ name }))];
  };
  // USDJPY price from MT4 when it's in Market Watch, else the one you typed.
  const liveUsdJpy = () => { const s = lv.connected && lv.symbols.find(x => symKey(x.name) === 'USDJPY'); return s ? (s.bid + s.ask) / 2 : null; };
  const usdJpy = () => liveUsdJpy() || state.usdJpy;
  const pickDefault = () => {
    const names = symbols().map(s => s.name);
    if (!names.includes(state.symbol)) state.symbol = names.find(n => /XAU|GOLD/i.test(n)) || names[0];
  };
  pickDefault();
  const liveSym = () => (lv.connected ? lv.symbols.find(s => s.name === state.symbol) : null);
  const spec = () => liveSym() || fallbackSpec(state.symbol, state.entry, usdJpy());
  const balance = () => (lv.connected ? lv.account.balance : state.manualBalance);
  const currency = () => (lv.connected ? lv.account.currency : 'USD');
  const priceNow = () => { const s = liveSym(); return s ? (state.side === 'buy' ? s.ask : s.bid) : null; };

  view.innerHTML = `
    <div class="page-head"><h1>Position size</h1><span id="mt4state" class="status"></span></div>
    <section class="card calc-card">
      <div class="card-head"><h2>Calculator</h2><span class="muted" id="specnote"></span></div>
      <div class="seg" id="side"><button data-v="buy" class="buy">Buy</button><button data-v="sell" class="sell">Sell</button></div>
      <div class="row3">
        <label>Symbol<select id="sym"></select></label>
        <label>Order<select id="kind"><option value="market">Market (now)</option><option value="limit">Limit</option><option value="stop">Stop</option></select></label>
        <label>Balance <span id="cur2"></span><input id="balance" type="number" step="any" min="0" inputmode="decimal"></label>
      </div>
      <div class="row3">
        <label>Entry price<input id="entry" type="number" step="any" inputmode="decimal"></label>
        <label>Stop loss price<input id="sl" type="number" step="any" inputmode="decimal"></label>
        <label>Take profit price <small class="muted">optional</small><input id="tp" type="number" step="any" inputmode="decimal"></label>
      </div>
      <p class="small"><button class="btn sm" id="usenow" hidden>Use price now</button></p>
      <div class="row2" id="convrow" hidden>
        <label>USDJPY price <small class="muted">to turn yen into USD</small><input id="usdjpy" type="number" step="any" min="0" inputmode="decimal" placeholder="e.g. 155.20"></label>
        <span class="muted small conv-note" id="convnote"></span>
      </div>
      <div class="row2">
        <label>Risk %<input id="riskpct" type="number" step="any" min="0" inputmode="decimal"></label>
        <label>Risk amount <span id="cur1"></span><input id="riskmoney" type="number" step="any" min="0" inputmode="decimal"></label>
      </div>
      <div id="calc" class="calc"></div>
      <div class="order-box">
        <button class="btn big-btn" id="send" disabled></button>
        <p class="muted small" id="sendnote"></p>
        <p class="order-status" id="orderstatus" role="status"></p>
        <p class="small" id="propnote"></p>
        ${mind?.before ? `<p class="small"><a href="#/mind?moment=before&min=${mind.before}&start=1">🧘 Meditate ${mind.before} min before this trade</a></p>` : ''}
      </div>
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
    // A market order fills at the current price, so size it from that price.
    const marketLive = state.kind === 'market' && !!priceNow();
    if (marketLive) state.entry = priceNow();
    el('entry').readOnly = marketLive;
    if (marketLive && document.activeElement !== el('entry')) el('entry').value = fix(state.entry, d);
    el('cur1').textContent = el('cur2').textContent = cur ? `(${cur})` : '';
    el('balance').readOnly = !!lv.connected;
    if (document.activeElement !== el('balance')) el('balance').value = bal ?? '';
    el('usenow').hidden = !priceNow() || marketLive;
    // Yen cross that MT4 isn't sending: ask for (or show) the USDJPY price used to convert.
    const conv = !liveSym() && needsUsdJpy(state.symbol);
    el('convrow').hidden = !conv;
    if (conv) {
      el('usdjpy').readOnly = !!liveUsdJpy();
      if (document.activeElement !== el('usdjpy')) el('usdjpy').value = usdJpy() ? +usdJpy().toFixed(3) : '';
      el('convnote').textContent = liveUsdJpy() ? `From ${mtName(lv)}.` : `Type today's USDJPY price. Profit on ${symKey(state.symbol)} is in yen; this turns it into USD.`;
    }
    // keep % and amount in step with each other and the balance
    if (state.lastEdited === 'pct') state.riskMoney = bal > 0 && state.riskPct != null ? Math.round(bal * state.riskPct) / 100 : state.riskMoney;
    else if (bal > 0 && state.riskMoney != null) state.riskPct = (state.riskMoney / bal) * 100;
    if (document.activeElement !== el('riskpct')) el('riskpct').value = state.riskPct != null ? +state.riskPct.toFixed(2) : '';
    if (document.activeElement !== el('riskmoney')) el('riskmoney').value = state.riskMoney != null ? +state.riskMoney.toFixed(2) : '';

    el('specnote').textContent = !s ? '' : s.estimated ? 'standard contract sizes — start MT4 or MT5 with the GoldbookSync EA for your broker\'s exact values'
      : `${s.name}: 1 lot = ${s.contract.toLocaleString()} · ${money(s.tickValue / s.tickSize * s.point, cur)} per point per lot`;

    const r = sizePosition({ spec: s, side: state.side, entry: state.entry, sl: state.sl, tp: state.tp, riskMoney: state.riskMoney, balance: bal });
    const propOn = prop?.active && prop.connected && lv.connected && String(lv.account.number) === String(prop.rules.account);
    if (propOn && r.lots) {
      if (prop.breached) r.problems.push('Funded account: your daily loss or max loss limit is reached — no new trades.');
      else if (r.risk > prop.newTradeRisk) r.problems.push(`Funded account: this risks ${money(r.risk, cur)} but only ${money(prop.newTradeRisk, cur)} is left before your ${prop.dailyRoom <= prop.maxRoom ? 'daily loss' : 'max loss'} limit (after what your open trades risk). Lower the risk.`);
    }
    if (r.lots && r.margin != null && lv.connected && r.margin > lv.account.freeMargin) {
      r.problems.push(`This needs ${money(r.margin, cur)} of margin but you only have ${money(lv.account.freeMargin, cur)} free, so ${mtName(lv)} would refuse it. Lower the risk or use a wider stop.`);
    }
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

    // Order button
    state.result = r;
    const type = { market: 0, limit: 2, stop: 4 }[state.kind] + (state.side === 'sell' ? 1 : 0);
    state.type = type;
    const limitMsg = lim?.reached ? `Max trades per day reached (${lim.used} of ${lim.max}). No new trades until the next day.` : '';
    const blocked = limitMsg || tradingBlocked(lv) || (!liveSym() ? `This symbol is not in ${mtName(lv)}'s Market Watch.` : '');
    const send = el('send');
    send.className = `btn big-btn ${state.side}`;
    send.textContent = `${ORDER_TYPES[type]} ${r.lots ? r.lots.toFixed(2) : '—'} ${state.symbol}${state.kind === 'market' ? ' at market' : state.entry ? ' at ' + fix(state.entry, d) : ''}`;
    send.disabled = !!blocked || !r.lots || r.problems.length > 0 || state.busy;
    el('sendnote').innerHTML = esc(blocked || `You'll be asked to confirm. The order goes to ${mtName(lv)} straight away.`)
      + (lim?.max && !lim.reached ? ` <b>${lim.used} of ${lim.max} trades used today.</b>` : '');
    el('sendnote').classList.toggle('warn', !!limitMsg);
    el('propnote').innerHTML = propOn ? propLine(prop) : '';

    const a = lv.account;
    el('mt4state').className = 'status' + (lv.connected ? ' ok' : '');
    el('mt4state').textContent = lv.connected ? `${mtName(lv)} #${a.number} · balance ${money(a.balance, a.currency)}` : 'MetaTrader not connected — using standard contract sizes';
  }

  const numIn = v => (v === '' ? null : Number(v));
  fillSymbols(); setSide(state.side);
  el('sym').onchange = e => { state.symbol = e.target.value; pref('gb-calc-symbol', state.symbol); state.entry = state.sl = state.tp = null; el('entry').value = el('sl').value = el('tp').value = ''; render(); };
  $$('#side button').forEach(b => b.onclick = () => { setSide(b.dataset.v); render(); });
  el('kind').onchange = e => { state.kind = e.target.value; render(); };
  el('send').onclick = async () => {
    const r = state.result, s = spec(), d = s.digits, cur = currency();
    const lines = [
      `${ORDER_TYPES[state.type]} ${r.lots.toFixed(2)} lots ${state.symbol}${state.kind === 'market' ? ' at market (about ' + fix(priceNow(), d) + ')' : ' at ' + fix(state.entry, d)}`,
      `Stop loss ${fix(state.sl, d)} — risk ${money(r.risk, cur)}${r.riskPct != null ? ' (' + r.riskPct.toFixed(2) + '% of balance)' : ''}`,
      state.tp ? `Take profit ${fix(state.tp, d)}${r.reward != null ? ' — reward ' + money(r.reward, cur) : ''}` : 'No take profit',
      r.margin != null ? `Margin needed ${money(r.margin, cur)} (free margin ${money(lv.account.freeMargin, cur)})` : '',
      `Account #${lv.account.number} (${lv.account.server})`,
    ].filter(Boolean);
    if (!confirm(`Send this order to ${mtName(lv)}?\n\n` + lines.join('\n'))) return;
    state.busy = true; render();
    const say = (text, st) => { el('orderstatus').textContent = text; el('orderstatus').className = 'order-status ' + st; };
    await sendToMt4({ action: 'open', symbol: state.symbol, type: state.type, lots: r.lots,
      price: state.kind === 'market' ? 0 : state.entry, sl: state.sl, tp: state.tp || 0 }, 'Sending order', say);
    state.busy = false; render();
  };
  el('usdjpy').oninput = e => { state.usdJpy = numIn(e.target.value); pref('gb-calc-usdjpy', e.target.value); render(); };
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
    try { [lv, lim, prop] = await Promise.all([api('/mt4/live'), api('/limits').catch(() => lim), api('/prop').catch(() => prop)]); fillSymbols(); pickDefault(); render(); } catch { /* server restarting */ }
  }, 3000);
  onLeave(() => clearInterval(timer));
}

