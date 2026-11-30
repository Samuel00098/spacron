(() => {
  const originals = new Map();
  let collected = null;
  const skipped = 'script,style,noscript,template,textarea,input,select,pre,code,svg,math,[contenteditable]:not([contenteditable="false"]),[translate="no"],.notranslate,[hidden],[aria-hidden="true"]';

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window.parent || window.parent === window ||
        data?.type !== 'forge-preview:translation' || typeof data.requestId !== 'string') return;
    const reply = (result) => event.source.postMessage({
      ...result, type: 'forge-preview:translation-result', requestId: data.requestId,
    }, event.origin);

    if (data.action === 'restore') {
      for (const [node, { original, translated }] of originals) {
        if (node.isConnected && node.data === translated) node.data = original;
      }
      originals.clear();
      collected = null;
      return reply({});
    }

    if (data.action === 'collect' && document.body) {
      for (const [node, value] of originals) {
        if (!node.isConnected || node.data !== value.translated) originals.delete(node);
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let size = 0;
      let truncated = false;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || parent.closest(skipped)) continue;
        const original = originals.get(node)?.original ?? node.data;
        if (!/\p{L}/u.test(original) || !parent.getClientRects().length || getComputedStyle(parent).visibility !== 'visible') continue;
        if (original.trim().length > 1800) { truncated = true; continue; }
        if (size + original.length > 48000 || nodes.length >= 1200) { truncated = true; break; }
        size += original.length;
        nodes.push({ node, original, current: node.data });
      }
      collected = { token: data.requestId, nodes };
      return reply({ token: collected.token, texts: nodes.map((entry) => entry.original.trim()), truncated });
    }

    if (data.action === 'apply' && collected && data.token === collected.token &&
        Array.isArray(data.translations) && data.translations.length === collected.nodes.length &&
        data.translations.every((value) => typeof value === 'string')) {
      let applied = 0;
      collected.nodes.forEach(({ node, original, current }, index) => {
        if (!node.isConnected || node.data !== current) return;
        const translated = original.match(/^\s*/)[0] + data.translations[index].trim() + original.match(/\s*$/)[0];
        node.data = translated;
        if (translated === original) originals.delete(node);
        else originals.set(node, { original, translated });
        applied++;
      });
      collected = null;
      return reply({ applied });
    }
    reply({ error: 'The page changed. Try translating again.' });
  });
})();
