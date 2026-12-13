'use strict';
/* Mind page: meditation timer with a breathing guide (before / after a trade), pre-trade check-in,
   after-trade reflection, a 60-second reset and your history. Uses helpers from app.js
   ($, $$, api, esc, toast, onLeave, view, fmtTime). */

const TECHNIQUES = {
  box: { name: 'Box breathing (4-4-4-4)', steps: [['Breathe in', 4], ['Hold', 4], ['Breathe out', 4], ['Hold', 4]] },
  calm: { name: 'Calm (in 4, out 6)', steps: [['Breathe in', 4], ['Breathe out', 6]] },
  '478': { name: '4-7-8 (deep relax)', steps: [['Breathe in', 4], ['Hold', 7], ['Breathe out', 8]] },
  silent: { name: 'Silent timer', steps: [] },
};
const MOMENTS = { before: 'Before a trade', after: 'After a trade', anytime: 'Anytime' };
const FEEL = ['', '😣', '😕', '😐', '🙂', '😌'];
const CHECKS = [
  'I slept and ate well',
  'I\'m not trying to win back a loss',
  'This setup is in my trading plan',
  'I accept losing the money I\'m risking',
  'I\'m not trading out of boredom or FOMO',
];
const MIND_EMOTIONS = ['Calm', 'Confident', 'Happy', 'Relieved', 'Frustrated', 'Anxious', 'Angry', 'Greedy', 'Bored'];

// A soft bell made with the browser's audio (no sound files).
function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    for (const [f, delay] of [[528, 0], [792, 0.18]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + delay);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + delay + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + 3);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + delay); o.stop(ctx.currentTime + delay + 3.1);
    }
    setTimeout(() => ctx.close(), 4000);
  } catch { /* no audio available */ }
}

const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function mindView(query) {
  const q = new URLSearchParams(query || '');
  let { settings, log } = await api('/mind');
  const t = {
    moment: MOMENTS[q.get('moment')] ? q.get('moment') : 'anytime',
    minutes: Number(q.get('min')) || null,
    technique: settings.technique || 'box',
    feelBefore: null,
    running: false, paused: false, startedAt: 0, pausedFor: 0, pauseStart: 0, total: 0, timer: null, lastStep: -1,
  };
  if (!t.minutes) t.minutes = t.moment === 'before' ? settings.before || 3 : t.moment === 'after' ? settings.after || 2 : 5;

  view.innerHTML = `
    <div class="page-head"><h1>Mind</h1><span class="muted small">Your mental toolkit — reset before and after you trade</span></div>
    <section class="mind-grid">
      <div class="card mind-med" id="med"></div>
      <div class="mind-side">
        <div class="card"><h2>60-second reset</h2>
          <p class="muted small">Heart racing after a loss, or itching to jump in? One minute of slow breathing first.</p>
          <button class="btn primary" id="quick">Start 60-second reset</button></div>
        <div class="card" id="stats"></div>
        <div class="card"><h2>Reminders</h2>
          <p class="muted small">How long the Calculator and Live page suggest you meditate.</p>
          <div class="row3 mind-set">
            <label>Before a trade<input id="setbefore" type="number" min="0" max="120" value="${settings.before}"><small class="muted">minutes</small></label>
            <label>After a trade<input id="setafter" type="number" min="0" max="120" value="${settings.after}"><small class="muted">minutes</small></label>
            <label>Breathing<select id="settech">${Object.entries(TECHNIQUES).map(([k, v]) => `<option value="${k}"${k === settings.technique ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select></label>
          </div></div>
      </div>
    </section>
    <section class="grid2">
      <div class="card" id="checkin"></div>
      <div class="card" id="reflect"></div>
    </section>
    <section class="card" id="history"></section>`;

  // ---------- meditation timer ----------
  const med = $('#med');
  function renderSetup() {
    med.innerHTML = `
      <h2>Meditate</h2>
      <div class="seg seg3 mind-seg" id="moment">${Object.entries(MOMENTS).map(([k, v]) => `<button data-v="${k}" class="${k === t.moment ? 'on' : ''}">${v}</button>`).join('')}</div>
      <div class="mind-label">How long?</div>
      <div class="mind-mins" id="mins">${[1, 2, 3, 5, 10, 15, 20].map(m => `<button class="btn sm${m === t.minutes ? ' on' : ''}" data-m="${m}">${m} min</button>`).join('')}
        <label class="mind-custom"><input id="custom" type="number" min="1" max="120" placeholder="other" value="${[1, 2, 3, 5, 10, 15, 20].includes(t.minutes) ? '' : t.minutes}" aria-label="Other length in minutes"> min</label></div>
      <div class="mind-label">Breathing</div>
      <select id="tech">${Object.entries(TECHNIQUES).map(([k, v]) => `<option value="${k}"${k === t.technique ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
      <div class="mind-label">How do you feel right now? <small class="muted">optional</small></div>
      <div class="mind-feel" id="feelbefore">${[1, 2, 3, 4, 5].map(v => `<button data-f="${v}" class="${t.feelBefore === v ? 'on' : ''}" title="${v} of 5">${FEEL[v]}</button>`).join('')}</div>
      <button class="btn primary big-start" id="start">Start ${t.minutes} min</button>`;
    $$('#moment button', med).forEach(b => b.onclick = () => {
      t.moment = b.dataset.v;
      t.minutes = t.moment === 'before' ? settings.before || 3 : t.moment === 'after' ? settings.after || 2 : t.minutes;
      renderSetup();
    });
    $$('#mins [data-m]', med).forEach(b => b.onclick = () => { t.minutes = +b.dataset.m; renderSetup(); });
    $('#custom', med).oninput = e => { const v = Number(e.target.value); if (v > 0) { t.minutes = Math.min(120, v); $('#start', med).textContent = `Start ${t.minutes} min`; $$('#mins [data-m]', med).forEach(x => x.classList.remove('on')); } };
    $('#tech', med).onchange = e => { t.technique = e.target.value; };
    $$('#feelbefore button', med).forEach(b => b.onclick = () => { t.feelBefore = t.feelBefore === +b.dataset.f ? null : +b.dataset.f; renderSetup(); });
    $('#start', med).onclick = () => start();
  }

  function start(minutes = t.minutes, technique = t.technique) {
    Object.assign(t, { running: true, paused: false, startedAt: Date.now(), pausedFor: 0, total: minutes * 60, technique, lastStep: -1 });
    med.innerHTML = `
      <div class="mind-run">
        <div class="mind-moment">${esc(MOMENTS[t.moment])} · ${esc(TECHNIQUES[technique].name)}</div>
        <div class="breath-wrap"><div class="breath" id="breath"></div><div class="breath-text"><b id="phase">Get comfortable</b><span id="count"></span></div></div>
        <div class="mind-left" id="left">${mmss(t.total)}</div>
        <div class="mind-btns"><button class="btn" id="pause">Pause</button><button class="btn" id="stop">End</button></div>
      </div>`;
    $('#pause', med).onclick = () => {
      t.paused = !t.paused;
      if (t.paused) t.pauseStart = Date.now(); else t.pausedFor += Date.now() - t.pauseStart;
      $('#pause', med).textContent = t.paused ? 'Resume' : 'Pause';
      $('#phase', med).textContent = t.paused ? 'Paused' : '';
    };
    $('#stop', med).onclick = () => finish(false);
    clearInterval(t.timer);
    t.timer = setInterval(tick, 200);
    tick();
  }

  const elapsed = () => (Date.now() - t.startedAt - t.pausedFor - (t.paused ? Date.now() - t.pauseStart : 0)) / 1000;

  function tick() {
    if (!t.running || t.paused) return;
    const e = elapsed(), left = Math.max(0, t.total - e);
    $('#left', med).textContent = mmss(Math.ceil(left));
    const steps = TECHNIQUES[t.technique].steps;
    if (steps.length) {
      const cycle = steps.reduce((s, x) => s + x[1], 0);
      let at = e % cycle, i = 0;
      while (at >= steps[i][1]) { at -= steps[i][1]; i++; }
      const [label, secs] = steps[i];
      $('#phase', med).textContent = label;
      $('#count', med).textContent = Math.ceil(secs - at);
      const stepId = Math.floor(e / cycle) * 10 + i;
      if (stepId !== t.lastStep) { // animate the circle for this step
        t.lastStep = stepId;
        const b = $('#breath', med);
        b.style.transitionDuration = secs + 's';
        if (label === 'Breathe in') b.style.transform = 'scale(1)';
        if (label === 'Breathe out') b.style.transform = 'scale(0.55)';
      }
    } else {
      $('#phase', med).textContent = 'Just breathe';
      $('#count', med).textContent = '';
    }
    if (left <= 0) finish(true);
  }

  function finish(complete) {
    clearInterval(t.timer);
    const seconds = Math.round(Math.min(t.total, elapsed()));
    t.running = false;
    if (complete) chime();
    med.innerHTML = `
      <div class="mind-done">
        <h2>${complete ? 'Well done' : 'Session ended'} — ${mmss(seconds)}</h2>
        <div class="mind-label">How do you feel now?</div>
        <div class="mind-feel" id="feelafter">${[1, 2, 3, 4, 5].map(v => `<button data-f="${v}" title="${v} of 5">${FEEL[v]}</button>`).join('')}</div>
        <label>Note <small class="muted">optional</small><textarea id="mednote" rows="2" placeholder="${t.moment === 'before' ? 'What am I about to do, and why?' : t.moment === 'after' ? 'What happened, and how am I taking it?' : 'Anything on your mind?'}"></textarea></label>
        <button class="btn primary" id="savemed">Save</button> <button class="btn" id="skipmed">Don't save</button>
      </div>`;
    let feelAfter = null;
    $$('#feelafter button', med).forEach(b => b.onclick = () => { feelAfter = +b.dataset.f; $$('#feelafter button', med).forEach(x => x.classList.toggle('on', x === b)); });
    $('#savemed', med).onclick = async () => {
      await api('/mind/log', { body: { kind: 'meditation', moment: t.moment, seconds, technique: t.technique, feelBefore: t.feelBefore, feelAfter, note: $('#mednote', med).value } });
      toast('Session saved'); t.feelBefore = null; await reload(); renderSetup();
    };
    $('#skipmed', med).onclick = () => renderSetup();
  }

  // Leaving the page mid-session: keep what you did if it was at least half a minute.
  onLeave(() => {
    clearInterval(t.timer);
    if (t.running) {
      const seconds = Math.round(Math.min(t.total, elapsed()));
      if (seconds >= 30) api('/mind/log', { body: { kind: 'meditation', moment: t.moment, seconds, technique: t.technique, feelBefore: t.feelBefore, note: '(left the page early)' } }).catch(() => {});
    }
  });

  $('#quick').onclick = () => { t.moment = 'anytime'; window.scrollTo(0, 0); view.scrollTop = 0; start(1, 'calm'); };

  // ---------- reminders ----------
  const saveSettings = async () => {
    settings = await api('/mind/settings', { method: 'PUT', body: { before: $('#setbefore').value, after: $('#setafter').value, technique: $('#settech').value } });
    toast('Saved');
  };
  ['#setbefore', '#setafter', '#settech'].forEach(id => $(id).onchange = saveSettings);

  // ---------- pre-trade check-in ----------
  const ci = { calm: null, focus: null, energy: null, checks: new Set() };
  function renderCheckin() {
    const scale = key => `<div class="mind-scale"><span>${key[0].toUpperCase() + key.slice(1)}</span>${[1, 2, 3, 4, 5].map(v => `<button data-k="${key}" data-v="${v}" class="${ci[key] === v ? 'on' : ''}">${v}</button>`).join('')}</div>`;
    const rated = ci.calm && ci.focus && ci.energy;
    const ready = rated && ci.calm >= 3 && ci.focus >= 3 && ci.energy >= 3 && ci.checks.size === CHECKS.length;
    $('#checkin').innerHTML = `
      <h2>Pre-trade check-in</h2>
      <p class="muted small">Be honest — 1 is low, 5 is great.</p>
      ${scale('calm')}${scale('focus')}${scale('energy')}
      <div class="mind-checks">${CHECKS.map((c, i) => `<label><input type="checkbox" data-c="${i}" ${ci.checks.has(i) ? 'checked' : ''}> ${esc(c)}</label>`).join('')}</div>
      <div class="mind-verdict ${!rated ? '' : ready ? 'ok' : 'bad'}">${!rated ? 'Rate calm, focus and energy to see if you\'re ready.'
        : ready ? '✓ You\'re in a good state to trade. Stick to your plan.'
        : '✗ Not the best state for trading right now. Take a few minutes first.'}</div>
      <p>${rated && !ready ? `<button class="btn primary" id="cimed">Meditate ${settings.before || 3} min first</button> ` : ''}<button class="btn" id="cisave" ${rated ? '' : 'disabled'}>Save check-in</button></p>`;
    $$('#checkin [data-k]').forEach(b => b.onclick = () => { ci[b.dataset.k] = +b.dataset.v; renderCheckin(); });
    $$('#checkin [data-c]').forEach(c => c.onchange = () => { c.checked ? ci.checks.add(+c.dataset.c) : ci.checks.delete(+c.dataset.c); renderCheckin(); });
    if ($('#cimed')) $('#cimed').onclick = () => { t.moment = 'before'; t.minutes = settings.before || 3; window.scrollTo(0, 0); view.scrollTop = 0; start(); };
    $('#cisave').onclick = async () => {
      await api('/mind/log', { body: { kind: 'checkin', calm: ci.calm, focus: ci.focus, energy: ci.energy, checks: [...ci.checks].map(i => CHECKS[i]), ready } });
      toast('Check-in saved'); await reload();
    };
  }

  // ---------- after-trade reflection ----------
  const rf = { result: '', emotion: '' };
  function renderReflect() {
    $('#reflect').innerHTML = `
      <h2>After the trade</h2>
      <p class="muted small">Win or lose, close the loop before the next one.</p>
      <div class="mind-label">Result</div>
      <div class="mind-chips" id="rfres">${['Win', 'Loss', 'Breakeven'].map(r => `<button class="${rf.result === r ? 'on' : ''}" data-r="${r}">${r}</button>`).join('')}</div>
      <div class="mind-label">How do you feel?</div>
      <div class="mind-chips" id="rfemo">${MIND_EMOTIONS.map(e => `<button class="${rf.emotion === e ? 'on' : ''}" data-e="${e}">${e}</button>`).join('')}</div>
      <label>What did I do well? What will I do differently?<textarea id="rfnote" rows="3"></textarea></label>
      <p><button class="btn primary" id="rfsave">Save reflection</button> <button class="btn" id="rfmed">Meditate ${settings.after || 2} min</button></p>`;
    $$('#rfres button').forEach(b => b.onclick = () => { rf.result = rf.result === b.dataset.r ? '' : b.dataset.r; const n = $('#rfnote').value; renderReflect(); $('#rfnote').value = n; });
    $$('#rfemo button').forEach(b => b.onclick = () => { rf.emotion = rf.emotion === b.dataset.e ? '' : b.dataset.e; const n = $('#rfnote').value; renderReflect(); $('#rfnote').value = n; });
    $('#rfsave').onclick = async () => {
      const note = $('#rfnote').value.trim();
      if (!rf.emotion && !note) return toast('Pick a feeling or write a note first', true);
      await api('/mind/log', { body: { kind: 'reflection', result: rf.result, emotion: rf.emotion, note } });
      rf.result = rf.emotion = ''; renderReflect(); toast('Reflection saved'); await reload();
    };
    $('#rfmed').onclick = () => { t.moment = 'after'; t.minutes = settings.after || 2; window.scrollTo(0, 0); view.scrollTop = 0; start(); };
  }

  // ---------- progress and history ----------
  function renderHistory() {
    const meds = log.filter(e => e.kind === 'meditation');
    const week = meds.filter(e => e.at > Date.now() / 1000 - 7 * 86400).reduce((s, e) => s + e.seconds, 0);
    const days = new Set(meds.map(e => new Date(e.at * 1000).toLocaleDateString('en-CA')));
    let streak = 0;
    for (let d = new Date(); ; d.setDate(d.getDate() - 1)) {
      if (days.has(d.toLocaleDateString('en-CA'))) streak++;
      else if (streak || d.toDateString() !== new Date().toDateString()) break; // today may not be done yet
    }
    const before = meds.filter(e => e.moment === 'before').length, after = meds.filter(e => e.moment === 'after').length;
    $('#stats').innerHTML = `<h2>Your practice</h2>
      <div class="mind-stats"><div><b>${Math.round(week / 60)}</b><span>minutes this week</span></div><div><b>${streak}</b><span>day streak</span></div>
        <div><b>${before}</b><span>before trades</span></div><div><b>${after}</b><span>after trades</span></div></div>`;
    const line = e => {
      const when = new Date(e.at * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const body = e.kind === 'meditation'
        ? `🧘 <b>${mmss(e.seconds)}</b> ${esc(MOMENTS[e.moment] || '')} · ${esc(TECHNIQUES[e.technique]?.name || '')}${e.feelBefore || e.feelAfter ? ` · ${FEEL[e.feelBefore] || '·'} → ${FEEL[e.feelAfter] || '·'}` : ''}`
        : e.kind === 'checkin'
          ? `${e.ready ? '✅' : '⚠️'} <b>Check-in</b> calm ${e.calm} · focus ${e.focus} · energy ${e.energy}${e.ready ? ' · ready' : ' · not ready'}`
          : `📝 <b>Reflection</b>${e.result ? ' · ' + esc(e.result) : ''}${e.emotion ? ' · ' + esc(e.emotion) : ''}`;
      return `<li><span class="muted">${esc(when)}</span><div>${body}${e.note ? `<div class="muted small">${esc(e.note)}</div>` : ''}</div><button class="link danger" data-del="${e.id}" title="Delete">✕</button></li>`;
    };
    $('#history').innerHTML = `<h2>History</h2>${log.length ? `<ul class="mind-log">${log.slice(0, 40).map(line).join('')}</ul>` : '<p class="muted">Nothing yet — your sessions, check-ins and reflections show up here.</p>'}`;
    $$('#history [data-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this entry?')) return;
      await api('/mind/log/' + b.dataset.del, { method: 'DELETE' }); await reload();
    });
  }
  async function reload() { ({ settings, log } = await api('/mind')); renderHistory(); }

  renderSetup(); renderCheckin(); renderReflect(); renderHistory();
  if (q.get('start') === '1') start();
}
