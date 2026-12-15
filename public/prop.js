'use strict';
/* Funded (prop firm) account guard rails: the Dashboard card, its set-up form, and a one-line
   summary used by the Calculator and Live page. Uses helpers from app.js ($, $$, api, esc, toast, route). */

const PROP_PRESETS = {
  '50K 2-Step Winter Plan': { initial: 50000, target1: 10, target2: 5, maxLoss: 5000, dailyLossPct: 3, dailyBase: 'initial', consistencyPct: 50, profitableDayMin: 100, requireSl: true },
};
const PROP_PHASE_NAMES = { step1: 'Evaluation — Step 1', step2: 'Evaluation — Step 2', funded: 'Funded' };
const usd = v => (v == null ? '—' : (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

function propBar(label, used, limit, right, bad, note = '', good = false) {
  const pct = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0;
  return `<div class="goal prop-goal ${bad ? 'stop' : good ? 'done' : ''}">
    <div class="goal-top"><b>${label}</b><span class="${bad ? 'neg' : ''}">${right}</span></div>
    <div class="goal-bar"><i class="${good ? 'pos' : pct > 75 || bad ? 'neg' : 'pos'}" style="left:0;width:${pct}%"></i></div>
    ${note ? `<div class="goal-status muted">${note}</div>` : ''}</div>`;
}

function propCardHtml(p, liveAccount) {
  if (!p?.active) return `<div class="card-head"><h2>Funded account</h2><button class="btn sm" id="propedit">Set up</button></div>
    <p class="muted">Trading a prop firm challenge or funded account? Enter its rules and Goldbook watches your daily loss and max loss live, tracks your profit target and consistency, and refuses orders that could break a rule.</p>
    ${propForm(null, liveAccount)}`;
  const r = p.rules;
  const head = `<div class="card-head"><h2>Funded account · #${esc(r.account)}${r.name ? ' · ' + esc(r.name) : ''}</h2>
    <span><span class="status ${p.breached ? '' : 'ok'}">${esc(PROP_PHASE_NAMES[r.phase])}</span> <button class="btn sm" id="propedit">Edit</button></span></div>`;
  if (!p.connected) return head + `<p class="muted">Waiting for MetaTrader on account #${esc(r.account)} — log into it in MT4/MT5 with GoldbookSync running to see your limits live.</p>${propForm(r, liveAccount)}`;
  // Consistency only applies once funded (as in your plan); before that it's just shown for information.
  const cons = r.phase === 'funded' && p.consistency && r.consistencyPct
    ? propBar('Consistency', p.consistency.pct, r.consistencyPct, `${p.consistency.pct}% / ${r.consistencyPct}%`, p.consistency.pct > r.consistencyPct,
      `best day ${usd(p.consistency.bestDay)} of ${usd(p.consistency.total)} total profit`) : '';
  return head + `
    ${p.breached ? `<div class="alert-stop"><b>Limit reached</b> — ${p.dailyRoom <= 0 ? 'daily loss limit' : 'max loss limit'} hit. Goldbook won't send new orders.</div>`
      : p.danger ? `<div class="alert-stop"><b>Careful</b> — only ${usd(p.newTradeRisk)} of room left for a new trade today.</div>` : ''}
    <div class="prop-nums">
      <div><span>Balance</span><b>${usd(p.balance)}</b></div><div><span>Equity</span><b>${usd(p.equity)}</b></div>
      <div><span>Today</span><b class="${p.equity - p.startBalance >= 0 ? 'pos' : 'neg'}">${usd(p.equity - p.startBalance)}</b></div>
      <div><span>Max risk for a new trade</span><b>${usd(p.newTradeRisk)}</b></div>
    </div>
    <div class="prop-goals">
      ${propBar(`Daily loss (${r.dailyLossPct}%)`, p.dailyUsed, p.dailyLimit, `${usd(p.dailyUsed)} / ${usd(p.dailyLimit)}`, p.dailyRoom <= 0,
        `equity must stay above ${usd(p.dailyFloor)} today · ${usd(p.dailyRoom)} left`)}
      ${propBar('Max loss', Math.max(0, r.initial - p.equity), r.maxLoss, `${usd(Math.max(0, r.initial - p.equity))} / ${usd(r.maxLoss)}`, p.maxRoom <= 0,
        `equity must stay above ${usd(p.maxFloor)} · ${usd(p.maxRoom)} left`)}
      ${p.target ? propBar(`Profit target (${p.target.pct}%)`, Math.max(0, p.target.progress), p.target.amount, `${usd(p.target.progress)} / ${usd(p.target.amount)}`, false,
        p.target.progress >= p.target.amount ? 'Target reached 🎉' : `${usd(p.target.amount - p.target.progress)} to go`, true) : ''}
      ${cons}
    </div>
    <p class="muted small">Open trades risk ${usd(p.openRisk)} at their stop losses${p.openWithoutSl ? ` — <b class="neg">${p.openWithoutSl} open trade${p.openWithoutSl > 1 ? 's have' : ' has'} no stop loss</b>` : ''}.
      Daily limit from ${r.dailyBase === 'start' ? 'today\'s starting balance' : 'the initial balance'}; today started at ${usd(p.startBalance)}.${p.profitableDays != null ? ` Profitable days (≥ ${usd(r.profitableDayMin)}): ${p.profitableDays}.` : ''}</p>
    ${propForm(r, liveAccount)}`;
}

function propForm(r, liveAccount) {
  const v = (k, d) => esc(r?.[k] ?? d ?? '');
  return `<form id="propform" hidden class="prop-form">
    <div class="row3">
      <label>Account number<input name="account" value="${v('account', liveAccount || '')}" placeholder="MT4/MT5 login" inputmode="numeric"></label>
      <label>Plan name<input name="name" value="${v('name', '')}" placeholder="e.g. 50K 2-Step Winter Plan"></label>
      <label>Phase<select name="phase">${Object.entries(PROP_PHASE_NAMES).map(([k, n]) => `<option value="${k}"${(r?.phase || 'step1') === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <p class="small">Preset: ${Object.keys(PROP_PRESETS).map(n => `<button type="button" class="btn sm" data-preset="${esc(n)}">${esc(n)}</button>`).join(' ')}</p>
    <div class="row3">
      <label>Initial balance<input name="initial" type="number" step="any" value="${v('initial', 50000)}"></label>
      <label>Max loss ($)<input name="maxLoss" type="number" step="any" value="${v('maxLoss', 5000)}"></label>
      <label>Daily loss (%)<input name="dailyLossPct" type="number" step="any" value="${v('dailyLossPct', 3)}"></label>
    </div>
    <div class="row3">
      <label>Step 1 profit target (%)<input name="target1" type="number" step="any" value="${v('target1', 10)}"></label>
      <label>Step 2 profit target (%)<input name="target2" type="number" step="any" value="${v('target2', 5)}"></label>
      <label>Daily loss measured from<select name="dailyBase"><option value="initial"${r?.dailyBase !== 'start' ? ' selected' : ''}>Initial balance</option><option value="start"${r?.dailyBase === 'start' ? ' selected' : ''}>Today's starting balance</option></select></label>
    </div>
    <div class="row3">
      <label>Consistency (%) <small class="muted">funded</small><input name="consistencyPct" type="number" step="any" value="${v('consistencyPct', '')}" placeholder="off"></label>
      <label>Profitable day = at least ($)<input name="profitableDayMin" type="number" step="any" value="${v('profitableDayMin', '')}" placeholder="off"></label>
      <label class="prop-check"><input type="checkbox" name="requireSl" ${r?.requireSl === false ? '' : 'checked'}> Every trade needs a stop loss</label>
    </div>
    <p class="muted small">Check these against your prop firm's rules — firms differ in how they measure the daily loss.</p>
    <button class="btn primary">Save</button> <button type="button" class="btn" id="propcancel">Cancel</button>
    ${r ? ' <button type="button" class="btn danger" id="propremove">Remove guard rails</button>' : ''}
  </form>`;
}

function bindPropCard() {
  const form = $('#propform');
  if (!form) return;
  $('#propedit').onclick = () => { form.hidden = !form.hidden; };
  $('#propcancel').onclick = () => { form.hidden = true; };
  $$('[data-preset]', form).forEach(b => b.onclick = () => {
    const p = PROP_PRESETS[b.dataset.preset];
    for (const [k, val] of Object.entries(p)) {
      const el = form.elements[k];
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = !!val; else el.value = val;
    }
    if (!form.elements.name.value) form.elements.name.value = b.dataset.preset;
  });
  form.onsubmit = async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    body.requireSl = form.elements.requireSl.checked;
    if (!body.account) return toast('Enter the account number of your funded account', true);
    try { await api('/prop', { method: 'PUT', body }); toast('Saved'); route(); } catch (err) { toast(err.message, true); }
  };
  if ($('#propremove')) $('#propremove').onclick = async () => {
    if (!confirm('Remove the funded account guard rails?')) return;
    await api('/prop', { method: 'PUT', body: { account: '' } }); route();
  };
}

// One line for the Calculator / Live page. Returns '' when no funded account is set up for this account.
function propLine(p) {
  if (!p?.active || !p.connected) return '';
  if (p.breached) return `<b class="neg">Funded account: limit reached — no new trades.</b>`;
  return `Funded account: daily loss room <b>${usd(p.dailyRoom)}</b> · max loss room <b>${usd(p.maxRoom)}</b> · a new trade may risk at most <b>${usd(p.newTradeRisk)}</b>`;
}
