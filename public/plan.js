'use strict';
/* Plan page: your trading plans — charting process, entry criteria, entry models (pictures),
   trade management, exit criteria and notes. Saves as you type.
   Uses helpers from app.js ($, $$, api, esc, toast, onLeave, view). */

const PLAN_LIST_FIELDS = {
  charting: { title: 'Charting process', icon: '▤', placeholder: 'e.g. Mark HTF levels (4H/1H) + daily bias', empty: 'The steps you go through on the chart, in order.' },
  entry: { title: 'Entry criteria', icon: '✓', placeholder: 'e.g. Liquidity swept below the Asian low', empty: 'Add the conditions that must be true before you enter.' },
  exit: { title: 'Exit criteria', icon: '⇥', placeholder: 'e.g. Close if price closes back inside the range', empty: 'Add your exit rules so you don\'t freestyle.' },
};

async function planView(id) {
  let plans = await api('/plans');
  if (!plans.length) { const p = await api('/plans', { body: { name: '' } }); plans = [p]; }
  let plan = plans.find(p => p.id === id) || plans[0];
  if (plan.id !== id) history.replaceState(null, '', '#/plans/' + plan.id);

  view.innerHTML = `
    <div class="page-head"><h1>Trading plan</h1><span class="muted small" id="saved"></span></div>
    <div class="plan-layout">
      <aside class="card plan-side">
        <ul class="plan-list">${plans.map(p => `<li class="${p.id === plan.id ? 'on' : ''}"><a href="#/plans/${p.id}">${esc(p.name || 'Untitled plan')}</a></li>`).join('')}</ul>
        <button class="btn sm" id="newplan">+ New plan</button>
      </aside>
      <section class="card plan-edit" id="planedit"></section>
    </div>`;

  const edit = $('#planedit');
  let timer = null;
  const saved = $('#saved');
  const save = () => {
    clearTimeout(timer);
    saved.textContent = 'Saving…';
    timer = setTimeout(async () => {
      try {
        await api('/plans/' + plan.id, { method: 'PUT', body: { name: plan.name, charting: plan.charting, entry: plan.entry, exit: plan.exit, management: plan.management, notes: plan.notes } });
        saved.textContent = 'Saved';
        const li = $(`.plan-list li.on a`); if (li) li.textContent = plan.name || 'Untitled plan';
      } catch (e) { saved.textContent = 'Not saved: ' + e.message; }
    }, 500);
  };
  onLeave(() => { if (timer) { clearTimeout(timer); api('/plans/' + plan.id, { method: 'PUT', body: plan }).catch(() => {}); } });

  const listSection = key => {
    const f = PLAN_LIST_FIELDS[key];
    return `<div class="plan-sec">
      <div class="plan-sec-head"><h3><span class="plan-ico">${f.icon}</span>${f.title}</h3><button class="btn sm" data-add="${key}">+ Add</button></div>
      <ol class="plan-items" data-list="${key}">${plan[key].map((v, i) => `
        <li draggable="true" data-i="${i}"><span class="plan-num">${i + 1}</span><span class="plan-drag" title="Drag to reorder">⠿</span>
          <input value="${esc(v)}" placeholder="${esc(f.placeholder)}" aria-label="${f.title} ${i + 1}">
          <button class="link danger" data-del title="Remove">✕</button></li>`).join('')}</ol>
      ${plan[key].length ? '' : `<p class="muted small">${esc(f.empty)}</p>`}
    </div>`;
  };
  const imgs = slot => plan.images.filter(i => i.slot === slot);
  const imgBox = (slot, label) => `<div class="plan-imgcol"><span class="small muted">${label}</span>
    <div class="plan-drop" data-slot="${slot}" tabindex="0" title="Click to choose a picture, or paste / drop one here">
      ${imgs(slot).length ? `<div class="plan-thumbs">${imgs(slot).map(i => `<figure><img src="${esc(i.src)}" data-full="${esc(i.src)}" alt="${esc(label)}"><button class="link danger" data-delimg="${i.id}" title="Remove picture">✕</button></figure>`).join('')}</div>`
        : '<span class="plan-ph">🖼<small>Click, paste or drop a picture</small></span>'}
      ${slot === 'example' && imgs(slot).length ? '<small class="muted plan-more">+ click, paste or drop to add more</small>' : ''}
    </div><input type="file" accept="image/*" ${slot === 'example' ? 'multiple' : ''} hidden data-file="${slot}"></div>`;

  function render() {
    edit.innerHTML = `
      <label>Plan type<input id="pname" value="${esc(plan.name)}" placeholder="e.g. LQ Sweep Entry Model"></label>
      ${listSection('charting')}
      ${listSection('entry')}
      <div class="plan-sec"><h3><span class="plan-ico">◫</span>Entry models</h3>
        <div class="plan-imgs">${imgBox('setup', 'Setup screenshot')}${imgBox('example', 'Entry examples')}</div></div>
      <div class="plan-sec"><h3><span class="plan-ico">☰</span>Trade management rules</h3>
        <textarea id="pmanage" rows="4" placeholder="e.g. Partial at 1R, move SL to BE after 1R, set and forget etc.">${esc(plan.management)}</textarea></div>
      ${listSection('exit')}
      <div class="plan-sec"><h3><span class="plan-ico">✎</span>Trading notes</h3>
        <textarea id="pnotes" rows="5" placeholder="Why this works • Common mistakes • Non-negotiables • Reminders under pressure">${esc(plan.notes)}</textarea></div>
      <p class="right"><button class="btn danger" id="delplan">Delete this plan</button></p>`;
    bind();
  }

  function bind() {
    $('#pname').oninput = e => { plan.name = e.target.value; save(); };
    $('#pmanage').oninput = e => { plan.management = e.target.value; save(); };
    $('#pnotes').oninput = e => { plan.notes = e.target.value; save(); };

    // lists: type, add, remove, Enter for a new line, drag to reorder
    $$('[data-list]', edit).forEach(ol => {
      const key = ol.dataset.list;
      $$('li', ol).forEach(li => {
        const i = +li.dataset.i, input = $('input', li);
        input.oninput = () => { plan[key][i] = input.value; save(); };
        input.onkeydown = e => {
          if (e.key === 'Enter') { e.preventDefault(); plan[key].splice(i + 1, 0, ''); save(); render(); focusItem(key, i + 1); }
          if (e.key === 'Backspace' && !input.value && plan[key].length > 1) { e.preventDefault(); plan[key].splice(i, 1); save(); render(); focusItem(key, Math.max(0, i - 1)); }
        };
        $('[data-del]', li).onclick = () => { plan[key].splice(i, 1); save(); render(); };
        li.ondragstart = e => { if (e.target !== li) return; e.dataTransfer.setData('text/plain', key + ':' + i); li.classList.add('dragging'); };
        li.ondragend = () => li.classList.remove('dragging');
        li.ondragover = e => { e.preventDefault(); li.classList.add('over'); };
        li.ondragleave = () => li.classList.remove('over');
        li.ondrop = e => {
          e.preventDefault();
          const [fromKey, from] = (e.dataTransfer.getData('text/plain') || '').split(':');
          if (fromKey !== key || +from === i) return render();
          const [moved] = plan[key].splice(+from, 1);
          plan[key].splice(i, 0, moved);
          save(); render();
        };
      });
    });
    $$('[data-add]', edit).forEach(b => b.onclick = () => {
      const key = b.dataset.add;
      plan[key].push(''); save(); render(); focusItem(key, plan[key].length - 1);
    });

    // pictures
    $$('.plan-drop', edit).forEach(box => {
      const slot = box.dataset.slot, file = $(`[data-file="${slot}"]`, edit);
      box.onclick = e => { if (!e.target.closest('img,button')) file.click(); };
      box.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } };
      file.onchange = () => addFiles(slot, file.files);
      box.ondragover = e => { e.preventDefault(); box.classList.add('over'); };
      box.ondragleave = () => box.classList.remove('over');
      box.ondrop = e => { e.preventDefault(); box.classList.remove('over'); addFiles(slot, e.dataTransfer.files); };
      box.onpaste = e => { const f = [...e.clipboardData.items].find(i => i.type.startsWith('image/'))?.getAsFile(); if (f) { e.preventDefault(); addFiles(slot, [f]); } };
    });
    $$('[data-delimg]', edit).forEach(b => b.onclick = async e => {
      e.stopPropagation();
      if (!confirm('Remove this picture?')) return;
      await api(`/plans/${plan.id}/images/${b.dataset.delimg}`, { method: 'DELETE' });
      plan.images = plan.images.filter(i => i.id !== b.dataset.delimg); render();
    });

    $('#delplan').onclick = async () => {
      if (!confirm(`Delete the plan "${plan.name || 'Untitled plan'}" and its pictures? This cannot be undone.`)) return;
      clearTimeout(timer); timer = null;
      await api('/plans/' + plan.id, { method: 'DELETE' });
      location.hash = '#/plans';
    };
  }

  function focusItem(key, i) { $$(`[data-list="${key}"] li input`, edit)[i]?.focus(); }

  async function addFiles(slot, files) {
    for (const f of [...files].filter(f => f.type.startsWith('image/')).slice(0, slot === 'setup' ? 1 : 30)) {
      const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
      try {
        const img = await api(`/plans/${plan.id}/images`, { body: { slot, dataUrl } });
        if (slot === 'setup') plan.images = plan.images.filter(i => i.slot !== 'setup');
        plan.images.push(img);
        render();
        saved.textContent = 'Saved';
      } catch (e) { toast(e.message, true); }
    }
  }

  $('#newplan').onclick = async () => {
    const p = await api('/plans', { body: { name: '' } });
    location.hash = '#/plans/' + p.id;
  };
  render();
}
