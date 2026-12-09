'use strict';
/* Report page: daily / weekly / monthly reviews written by Claude from the journal.
   Uses helpers from app.js ($, $$, api, esc, fmtMoney, cls, toast, view, getSettings, pref). */

// Small, safe Markdown renderer for Claude's reports: headings, bullets, numbered lists, bold, italics.
function renderMarkdown(md) {
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*(?!\s)(.+?)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>');
  let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of String(md).split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) { close(); const n = Math.min(4, m[1].length + 1); html += `<h${n}>${inline(m[2])}</h${n}>`; }
    else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; }
    else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; }
    else if (!line.trim()) close();
    else { close(); html += `<p>${inline(line)}</p>`; }
  }
  close();
  return html;
}

const PERIOD_NAMES = { day: 'Daily', week: 'Weekly', month: 'Monthly' };

async function reportView(id) {
  const [st, list] = await Promise.all([getSettings(true), api('/reports')]);
  const today = new Date(Date.now() + (st.brokerGmtOffset ?? 0) * 1000).toISOString().slice(0, 10);
  const period = pref('gb-report-period') || 'day';
  const current = id ? await api('/reports/' + id).catch(() => null) : null;

  view.innerHTML = `
    <div class="page-head"><h1>Report</h1></div>
    <section class="grid2 report-grid">
      <div class="card">
        <h2>New report <small class="muted">· ${accountChoice && accountChoice !== 'all' ? (accountChoice === '' ? 'hand-added trades' : 'account #' + esc(accountChoice)) : 'all accounts'}</small></h2>
        ${st.anthropicKeySet ? '' : `<p class="warn">Add your Anthropic API key under <a href="#/settings">Connect → Claude</a> first.</p>`}
        <div class="seg seg3" id="period">
          ${['day', 'week', 'month'].map(p => `<button data-v="${p}" class="${p === period ? 'on' : ''}">${PERIOD_NAMES[p]}</button>`).join('')}
        </div>
        <label><span>For the <span id="plabel"></span> that includes</span><input type="date" id="rdate" value="${today}" max="${today}"></label>
        <button class="btn primary" id="write" ${st.anthropicKeySet ? '' : 'disabled'}>Write report with Claude</button>
        <p class="muted small" id="rstatus">Claude Opus 5.5 reads this period's closed trades, your notes, setups, emotions and mistakes, and your profit target and loss limit, then writes a review. Your trades are sent to Anthropic for this; a report usually takes under a minute.</p>
      </div>
      <div class="card">
        <h2>Past reports</h2>
        ${list.length ? `<ul class="report-list">${list.map(r => `
          <li class="${current?.id === r.id ? 'on' : ''}"><a href="#/report/${r.id}">
            <span><b>${esc(PERIOD_NAMES[r.period])}</b> · ${esc(r.label)}${r.account ? ` <small class="muted">#${esc(r.account)}</small>` : ''}</span>
            <span class="${cls(r.stats?.net)}">${fmtMoney(r.stats?.net)}</span></a></li>`).join('')}</ul>`
          : '<p class="muted">None yet.</p>'}
      </div>
    </section>
    <section class="card report" id="report">${current ? reportHtml(current) : '<p class="muted">Pick a period and press <b>Write report with Claude</b>, or open a past report.</p>'}</section>`;

  const setLabel = () => { $('#plabel').textContent = { day: 'day', week: 'week', month: 'month' }[pref('gb-report-period') || 'day']; };
  setLabel();
  $$('#period button').forEach(b => b.onclick = () => {
    pref('gb-report-period', b.dataset.v);
    $$('#period button').forEach(x => x.classList.toggle('on', x === b));
    setLabel();
  });
  $('#write').onclick = async () => {
    const btn = $('#write'), status = $('#rstatus');
    btn.disabled = true;
    const started = Date.now();
    const tick = setInterval(() => { status.textContent = `Claude is writing the report… ${Math.round((Date.now() - started) / 1000)}s`; }, 1000);
    try {
      const rep = await api('/reports', { body: { period: pref('gb-report-period') || 'day', date: $('#rdate').value, account: accountChoice ?? 'all' } });
      location.hash = '#/report/' + rep.id;
    } catch (e) {
      status.textContent = e.message; status.classList.add('warn'); btn.disabled = false;
    } finally { clearInterval(tick); }
  };
  if (current) {
    $('#delrep').onclick = async () => {
      if (!confirm('Delete this report?')) return;
      await api('/reports/' + current.id, { method: 'DELETE' });
      location.hash = '#/report';
    };
  }
}

function reportHtml(r) {
  const s = r.stats || {};
  const created = new Date(r.createdAt * 1000).toLocaleString();
  return `
    <div class="card-head"><h2>${esc(PERIOD_NAMES[r.period])} report · ${esc(r.label)}${r.account ? ` · #${esc(r.account)}` : ''}</h2>
      <button class="btn sm danger" id="delrep">Delete</button></div>
    <div class="report-kpis">
      ${kpi('Net P/L', fmtMoney(s.net), cls(s.net))}${kpi('Trades', `${s.trades} <small>${s.wins}W / ${s.losses}L</small>`)}
      ${kpi('Win rate', s.winRate != null ? s.winRate + '%' : '—')}${kpi('Profit factor', s.profitFactor ?? '—')}
    </div>
    <article class="report-text">${renderMarkdown(r.text)}</article>
    ${r.truncated ? '<p class="warn">The report was cut off before the end. Try writing it again.</p>' : ''}
    <p class="muted small">Written by Claude (${esc(r.model || 'Claude')}) on ${esc(created)}. It can make mistakes — check it against your trades.</p>`;
}
