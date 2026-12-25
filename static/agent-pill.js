/* Draws the state sent by src/lib/services/agent-pill.ts and reports clicks. */
(() => {
  const $ = (id) => document.getElementById(id);
  const pill = $('pill');
  let hoverTimer = 0;
  let hovered = false;
  // A click counts only after the pill has been still for a moment, so one meant
  // for the app below, or for a button that was just replaced, does nothing.
  let armedAt = 0;
  let shown = '';

  const box = $('box');
  const act = (id, text) => { if (performance.now() >= armedAt) window.pill.send('action', { id, text }); };
  $('talk').onclick = () => act(pill.dataset.mic ? 'mute' : 'talk');
  $('mic').onclick = () => act('talk', box.value);
  $('live').onclick = () => act('live');
  $('send').onclick = () => act('submit', box.value);
  box.onkeydown = (event) => {
    if (event.key === 'Escape') window.pill.send('blur');
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (box.value.trim()) window.pill.send('action', { id: 'submit', text: box.value });
  };
  let canLive = false;
  let wasWorking = false;
  const typed = () => {
    const some = Boolean(box.value.trim());
    $('send').hidden = !some;
    $('live').hidden = some || !canLive;
  };
  box.oninput = typed;
  window.addEventListener('focus', () => { if (!$('compose').hidden) box.focus(); });
  $('stop').onclick = () => act('stop');
  $('close').onclick = () => act('close');

  function button(entry) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = entry.label;
    if (entry.primary) el.className = 'primary';
    el.onclick = () => act(entry.id);
    return el;
  }

  function line(row) {
    const el = document.createElement('div');
    el.className = 'line';
    el.dataset.tone = row.tone;
    for (const [tag, text] of [['i', ''], ['b', row.label], ['span', row.text]]) {
      const part = document.createElement(tag);
      part.textContent = text;
      if (text) part.title = text;
      el.append(part);
    }
    return el;
  }
  let shownRows = '';

  window.pill.onState((state) => {
    if (!state) return;
    for (const name of ['bg', 'fg', 'accent']) {
      const color = state.theme && state.theme[name];
      if (color) document.documentElement.style.setProperty(`--${name}`, color);
      else document.documentElement.style.removeProperty(`--${name}`);
    }
    pill.dataset.phase = state.phase;
    pill.dataset.row = String(state.spot || 'top').split('-')[0];
    pill.dataset.mic = state.mic || '';
    const talk = !state.mic ? 'Finish speaking' : state.mic === 'muted' ? 'Turn the microphone on' : 'Turn the microphone off';
    $('talk').title = talk;
    $('talk').setAttribute('aria-label', talk);
    $('title').textContent = state.title || '';
    $('hint').textContent = state.hint || '';
    $('text').textContent = state.text || '';
    $('text').hidden = !state.text;
    const rows = state.rows || [];
    if (JSON.stringify(rows) !== shownRows) {
      shownRows = JSON.stringify(rows);
      $('rows').replaceChildren(...rows.map(line));
    }
    $('rows').hidden = !rows.length;
    const all = state.buttons || [];
    const buttons = all.filter((entry) => !entry.top);
    const key = JSON.stringify([all, state.phase === 'live' ? '' : state.text]); // a call's text changes as people speak
    if (key !== shown) {
      shown = key;
      $('buttons').replaceChildren(...buttons.map(button));
      $('top').replaceChildren(...all.filter((entry) => entry.top).map(button));
      $('text').scrollTop = 0;
      if (all.length) armedAt = performance.now() + 400;
    }
    $('top').hidden = all.length === buttons.length;
    $('buttons').hidden = !buttons.length;
    $('more').hidden = !state.text && !rows.length && !buttons.length;
    // A call's words grow at the end: keep the newest in sight.
    if (state.phase === 'live') $('text').scrollTop = $('text').scrollHeight;
    // Kept until the agent has it, so a task that could not start is not lost.
    const working = state.phase === 'working' && Boolean(state.canStop);
    if (working && !wasWorking) box.value = '';
    wasWorking = working;
    $('compose').hidden = !state.compose;
    if (state.compose) {
      box.placeholder = state.compose.placeholder;
      canLive = state.compose.live;
      const speak = state.compose.shortcut ? `Speak (${state.compose.shortcut})` : 'Speak';
      $('mic').title = speak;
      $('mic').setAttribute('aria-label', speak);
    }
    typed();
    $('stop').hidden = !state.canStop;
    $('close').hidden = !state.closeLabel;
    $('close').title = state.closeLabel || '';
    $('close').setAttribute('aria-label', state.closeLabel || '');
    if (state.phase !== 'listening') $('talk').style.setProperty('--level', 0);
    pill.hidden = false;
    // Long dictation: keep the newest words in sight.
    $('title').scrollLeft = state.phase === 'listening' ? $('title').scrollWidth : 0;
  });
  window.pill.onLevel((level) => $('talk').style.setProperty('--level', Math.min(1, level * 12)));

  new ResizeObserver(() => {
    const size = pill.getBoundingClientRect();
    if (size.width) window.pill.send('size', { width: size.width, height: size.height });
  }).observe(pill);

  const setHover = (on) => {
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    if (hovered === on || dragging) return;
    hovered = on;
    if (on) armedAt = Math.max(armedAt, performance.now() + 100);
    window.pill.send('hover', on);
  };
  // Dragged by its grip or top line. The Electron side follows the mouse itself,
  // because positions in this page change as the window moves.
  let dragging = false;
  pill.addEventListener('mousedown', (event) => {
    // Pressing the grip must not take the cursor out of the text box.
    if (event.target.closest('.grip')) event.preventDefault();
  });
  pill.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button') || !event.target.closest('#row, .grip')) return;
    dragging = true;
    pill.setPointerCapture(event.pointerId);
    document.body.classList.add('dragging');
    window.pill.send('drag', 'start');
  });
  pill.addEventListener('pointermove', () => { if (dragging) window.pill.send('drag', 'move'); });
  pill.addEventListener('lostpointercapture', () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('dragging');
    window.pill.send('drag', 'end');
    // It may have settled away from the mouse.
    setHover(false);
  });

  // Resting the mouse here, not passing over it, makes a click-through pill clickable.
  document.addEventListener('mousemove', () => {
    if (!hovered && !hoverTimer) hoverTimer = setTimeout(() => setHover(true), 200);
  });
  document.documentElement.addEventListener('mouseleave', () => setHover(false));

  window.pill.send('ready');
})();
