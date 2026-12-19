import {
  BUG_RECORDER_MAX_STEPS,
  BUG_RECORDER_STEP_PREFIX,
  BUG_RECORDER_STOP_PREFIX,
  type BugAssertion,
  type BugLocator,
} from '../../src/lib/services/bugRecorderTypes';

/**
 * Page scripts for Record Bug. They run in an isolated world (BUG_RECORDER_WORLD_ID)
 * so they never see or mutate page JS state, and they report through
 * `console.info` prefixes that BrowserManager/BugRecorder filter out of the
 * user-facing console.
 *
 * Deliberately never reads input values, form data, cookies or network bodies.
 * Keep these strings free of template interpolation except JSON.stringify of
 * trusted literals.
 */

const DOM_HELPERS = `
const __norm = (value) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim();
const __text = (value) => __norm(value).slice(0, 80);
const ROLE_CANDIDATES = 'a[href],button,input,select,textarea,h1,h2,h3,h4,h5,h6,summary,[role],[tabindex]';
const __roleOf = (el) => {
  if (!el || el.nodeType !== 1) return null;
  const explicit = el.getAttribute && el.getAttribute('role');
  if (explicit) return explicit.trim().toLowerCase();
  const tag = el.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a' && el.hasAttribute('href')) return 'link';
  if (tag === 'summary') return 'button';
  if (tag === 'select') return 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'search') return 'searchbox';
    if (type === 'range') return 'slider';
    return 'textbox';
  }
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'img') return 'img';
  return null;
};
const __nameOf = (el) => {
  if (!el || el.nodeType !== 1) return '';
  const aria = el.getAttribute('aria-label');
  if (aria && __norm(aria)) return __norm(aria);
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const parts = labelledBy.split(/\\s+/).map((id) => {
      const ref = document.getElementById(id);
      return ref ? ref.textContent || '' : '';
    }).join(' ');
    if (__norm(parts)) return __norm(parts);
  }
  if (el.labels && el.labels.length) {
    const label = Array.from(el.labels).map((l) => l.textContent || '').join(' ');
    if (__norm(label)) return __norm(label).slice(0, 120);
  }
  const alt = el.getAttribute('alt');
  if (alt && __norm(alt)) return __norm(alt).slice(0, 120);
  const placeholder = el.getAttribute('placeholder');
  if (placeholder && __norm(placeholder)) return __norm(placeholder).slice(0, 120);
  if (el.tagName === 'INPUT' && (el.type === 'submit' || el.type === 'button')) {
    const value = el.getAttribute('value');
    if (value && __norm(value)) return __norm(value).slice(0, 120);
  }
  const title = el.getAttribute('title');
  if (!__norm(el.innerText || '') && title && __norm(title)) return __norm(title).slice(0, 120);
  return (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
};
const __unique = (selector) => {
  try { return document.querySelectorAll(selector).length === 1; } catch (e) { return false; }
};
const __cssPath = (el) => {
  if (!el || el.nodeType !== 1) return '';
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
    if (cur.id && __unique('#' + CSS.escape(cur.id))) {
      parts.unshift('#' + CSS.escape(cur.id));
      break;
    }
    let part = cur.tagName.toLowerCase();
    const parent = cur.parentElement;
    if (parent) {
      const sameTag = Array.prototype.filter.call(parent.children, (c) => c.tagName === cur.tagName);
      if (sameTag.length > 1) part += ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
    }
    parts.unshift(part);
    cur = cur.parentElement;
  }
  return parts.join(' > ');
};
const __resolve = (locator) => {
  let matches = [];
  try {
    if (locator.strategy === 'css') {
      matches = Array.from(document.querySelectorAll(locator.value));
    } else if (locator.strategy === 'testid') {
      matches = Array.from(document.querySelectorAll('[data-testid="' + CSS.escape(locator.value) + '"]'));
    } else if (locator.strategy === 'id') {
      matches = Array.from(document.querySelectorAll('#' + CSS.escape(locator.value)));
    } else if (locator.strategy === 'role') {
      const all = document.querySelectorAll(ROLE_CANDIDATES);
      for (let i = 0; i < all.length; i += 1) {
        if (__roleOf(all[i]) === locator.role && __nameOf(all[i]) === locator.name) matches.push(all[i]);
      }
    }
  } catch (e) {
    return { error: 'invalid-locator' };
  }
  if (matches.length === 0) return { error: 'not-found' };
  if (matches.length > 1) return { error: 'ambiguous', count: matches.length };
  return { ok: true, el: matches[0] };
};
`;

function recorderScript(): string {
  return `(() => {
  const PREFIX = ${JSON.stringify(BUG_RECORDER_STEP_PREFIX)};
  const STOP = ${JSON.stringify(BUG_RECORDER_STOP_PREFIX)};
  const MAX = ${BUG_RECORDER_MAX_STEPS};
  if (window.__spacronBugRecorder && window.__spacronBugRecorder.active) return 'already';
  ${DOM_HELPERS}
  let active = true;
  let count = 0;
  let scrollTimer = null;
  const interactiveSelector = 'a,button,input,select,textarea,label,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[data-testid],[onclick]';
  const __interactive = (el) => {
    if (!el || !el.closest) return el;
    return el.closest(interactiveSelector) || el;
  };
  const __locatorFor = (el) => {
    if (!el || el.nodeType !== 1) return { error: 'unsupported' };
    if (el.getRootNode && el.getRootNode() !== document) return { error: 'unsupported' };
    const tag = el.tagName.toLowerCase();
    const label = __text(__nameOf(el) || tag);
    const testid = el.getAttribute('data-testid');
    if (testid) {
      const selector = '[data-testid="' + CSS.escape(testid) + '"]';
      if (__unique(selector)) return { strategy: 'testid', value: testid, label, tag };
    }
    if (el.id) {
      const selector = '#' + CSS.escape(el.id);
      if (__unique(selector)) return { strategy: 'id', value: el.id, label, tag };
    }
    const role = __roleOf(el);
    const name = __nameOf(el);
    if (role && name) {
      const all = document.querySelectorAll(ROLE_CANDIDATES);
      let matches = 0;
      for (let i = 0; i < all.length; i += 1) {
        if (__roleOf(all[i]) === role && __nameOf(all[i]) === name) matches += 1;
        if (matches > 1) break;
      }
      if (matches === 1) return { strategy: 'role', value: role + ':' + name, role, name, label, tag };
    }
    const css = __cssPath(el);
    if (css && __unique(css)) return { strategy: 'css', value: css, label, tag };
    return { error: 'ambiguous' };
  };
  const stop = (reason) => {
    if (!active) return;
    active = false;
    if (scrollTimer) clearTimeout(scrollTimer);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('scroll', onScroll, true);
    window.__spacronBugRecorder = { active: false, stop: () => {} };
    if (reason) console.info(STOP + reason);
  };
  const emit = (step) => {
    if (!active) return;
    if (count >= MAX) { stop('limit'); return; }
    count += 1;
    console.info(PREFIX + JSON.stringify(step));
  };
  const onClick = (event) => {
    if (!event.isTrusted || event.button !== 0) return;
    let el = event.target;
    if (!el || el.nodeType !== 1) return;
    el = __interactive(el);
    if (el === document.body || el === document.documentElement) return;
    const locator = __locatorFor(el);
    if (locator.error === 'ambiguous') { stop('ambiguous-target'); return; }
    if (locator.error) { stop('unsupported-target'); return; }
    emit({ type: 'click', at: Date.now(), url: location.href, locator });
  };
  const onScroll = (event) => {
    const target = event.target;
    const isWindow = target === document || target === document.documentElement || target === document.body;
    if (!isWindow && !(target instanceof Element)) return;
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      if (!active) return;
      if (isWindow) {
        emit({ type: 'scroll', at: Date.now(), url: location.href, x: window.scrollX, y: window.scrollY, target: null });
      } else {
        const locator = __locatorFor(target);
        if (locator.error) return;
        emit({ type: 'scroll', at: Date.now(), url: location.href, x: target.scrollLeft, y: target.scrollTop, target: locator });
      }
    }, 350);
  };
  window.__spacronBugRecorder = { active: true, stop: () => stop('') };
  document.addEventListener('click', onClick, true);
  document.addEventListener('scroll', onScroll, true);
  return 'started';
})()`;
}

export function buildRecorderScript(): string {
  return recorderScript();
}

export function buildStopRecorderScript(): string {
  return `(() => {
  try {
    if (window.__spacronBugRecorder) window.__spacronBugRecorder.stop();
    window.__spacronBugRecorder = null;
  } catch (e) {}
  return true;
})()`;
}

export function buildClickReplayScript(locator: BugLocator): string {
  return `(() => {
  ${DOM_HELPERS}
  const resolved = __resolve(${JSON.stringify(locator)});
  if (resolved.error) return resolved;
  const el = resolved.el;
  try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return { error: 'not-visible' };
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const top = document.elementFromPoint(x, y);
  if (top && top !== el && !el.contains(top) && !top.contains(el)) {
    return { error: 'covered', coveredBy: String(top.tagName || '').toLowerCase() };
  }
  return { ok: true, x: x, y: y };
})()`;
}

export function buildScrollReplayScript(step: {
  x: number;
  y: number;
  target: BugLocator | null;
}): string {
  const payload = JSON.stringify({ x: step.x, y: step.y, target: step.target });
  return `(() => {
  ${DOM_HELPERS}
  const step = ${payload};
  if (step.target) {
    const resolved = __resolve(step.target);
    if (resolved.error) return resolved;
    try { resolved.el.scrollTo({ left: step.x, top: step.y, behavior: 'instant' }); } catch (e) { return { error: 'scroll-failed' }; }
  } else {
    window.scrollTo({ left: step.x, top: step.y, behavior: 'instant' });
  }
  return { ok: true };
})()`;
}

export function buildAssertionScript(assertion: BugAssertion): string {
  return `(() => {
  const kind = ${JSON.stringify(assertion.kind)};
  const expected = ${JSON.stringify(assertion.value)};
  if (kind === 'urlPath') {
    const normPath = (value) => {
      const trimmed = String(value || '').split(/[?#]/)[0].replace(/\\/+$/, '');
      return trimmed || '/';
    };
    const actualPath = location.pathname || '/';
    const passed = normPath(actualPath) === normPath(expected);
    return { passed: passed, actual: actualPath };
  }
  const bodyText = document.body ? (document.body.innerText || document.body.textContent || '') : '';
  const actualText = bodyText.replace(/\\s+/g, ' ').trim();
  const needle = String(expected || '').replace(/\\s+/g, ' ').trim();
  const passed = needle.length > 0 && actualText.toLowerCase().includes(needle.toLowerCase());
  return { passed: passed, actual: actualText.slice(0, 240) };
})()`;
}

export function buildPageInfoScript(): string {
  return `({ url: location.href, title: document.title || '', ready: document.readyState })`;
}
