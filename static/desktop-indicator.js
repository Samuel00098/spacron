// Computer-use overlay: draws the agent's cursor and temporary highlights.
(function () {
  // This window is this much larger than the app's window on every side (PAD in
  // electron/native/desktopIndicator.ts).
  var PAD = 4;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var PALETTE = {
    purple: { stroke: '#8b6eff', fill: 'rgba(139, 110, 255, 0.16)' },
    amber: { stroke: '#f59e0b', fill: 'rgba(245, 158, 11, 0.16)' },
    red: { stroke: '#ef4444', fill: 'rgba(239, 68, 68, 0.16)' },
    green: { stroke: '#22c55e', fill: 'rgba(34, 197, 94, 0.16)' },
    blue: { stroke: '#3b82f6', fill: 'rgba(59, 130, 246, 0.16)' },
  };

  var currentAnnotations = [];
  var fadeTimer = null;
  var clearTimer = null;

  function place(el, pointer) {
    // Percentages, so the spot stays right when this window is resized.
    el.style.left = 'calc(' + PAD + 'px + (100% - ' + PAD * 2 + 'px) * ' + pointer.x + ')';
    el.style.top = 'calc(' + PAD + 'px + (100% - ' + PAD * 2 + 'px) * ' + pointer.y + ')';
  }

  function point(pointer) {
    if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
    if (pointer.action !== 'click') return;
    var ripple = document.createElement('span');
    ripple.className = 'ripple';
    place(ripple, pointer);
    ripple.addEventListener('animationend', function () {
      ripple.remove();
    });
    document.body.appendChild(ripple);
  }

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    for (var key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) el.setAttribute(key, String(attrs[key]));
    }
    return el;
  }

  function clearAnnotationTimers() {
    if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = null; }
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
  }

  function clearAnnotations() {
    clearAnnotationTimers();
    currentAnnotations = [];
    var svg = document.getElementById('annotations');
    var labels = document.getElementById('labels');
    if (svg) {
      svg.classList.remove('fading');
      while (svg.firstChild) svg.removeChild(svg.firstChild);
    }
    if (labels) {
      labels.classList.remove('fading');
      while (labels.firstChild) labels.removeChild(labels.firstChild);
    }
  }

  function renderAnnotations() {
    var svg = document.getElementById('annotations');
    var labels = document.getElementById('labels');
    if (!svg || !labels) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    while (labels.firstChild) labels.removeChild(labels.firstChild);
    if (!currentAnnotations.length) return;

    var W = Math.max(1, window.innerWidth - PAD * 2);
    var H = Math.max(1, window.innerHeight - PAD * 2);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

    for (var i = 0; i < currentAnnotations.length; i++) {
      var item = currentAnnotations[i];
      if (!item || !Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
      var colors = PALETTE[item.color] || PALETTE.purple;
      var cx = item.x * W;
      var cy = item.y * H;
      var bw = Number.isFinite(item.width) ? Math.max(24, item.width * W) : Math.max(46, W * 0.065);
      var bh = Number.isFinite(item.height) ? Math.max(24, item.height * H) : Math.max(36, H * 0.055);
      var labelX = cx;
      var labelY = cy - bh / 2 - 34;

      if (item.kind === 'box') {
        var pad = 6;
        var rw = bw + pad * 2;
        var rh = bh + pad * 2;
        svg.appendChild(svgEl('rect', {
          class: 'ann-shape',
          x: cx - rw / 2,
          y: cy - rh / 2,
          width: rw,
          height: rh,
          rx: 8,
          ry: 8,
          fill: colors.fill,
          stroke: colors.stroke,
          'stroke-width': 3,
        }));
        labelY = cy - rh / 2 - 32;
      } else if (item.kind === 'arrow') {
        var fx = Number.isFinite(item.fromX) ? item.fromX * W : (cx > 110 ? cx - 84 : cx + 84);
        var fy = Number.isFinite(item.fromY) ? item.fromY * H : (cy > 90 ? cy - 64 : cy + 64);
        var dx = cx - fx;
        var dy = cy - fy;
        var dist = Math.hypot(dx, dy) || 1;
        var ux = dx / dist;
        var uy = dy / dist;
        // Stop shaft slightly before the exact point so the arrowhead meets it cleanly.
        var tipX = cx - ux * 6;
        var tipY = cy - uy * 6;
        var headLen = 14;
        var headHalf = 7;
        var baseX = tipX - ux * headLen;
        var baseY = tipY - uy * headLen;
        var px = -uy;
        var py = ux;

        svg.appendChild(svgEl('line', {
          class: 'ann-shape',
          x1: fx,
          y1: fy,
          x2: baseX,
          y2: baseY,
          stroke: colors.stroke,
          'stroke-width': 3.5,
          'stroke-linecap': 'round',
        }));
        svg.appendChild(svgEl('polygon', {
          class: 'ann-shape',
          points: tipX + ',' + tipY + ' ' + (baseX + px * headHalf) + ',' + (baseY + py * headHalf) + ' ' + (baseX - px * headHalf) + ',' + (baseY - py * headHalf),
          fill: colors.stroke,
        }));
        svg.appendChild(svgEl('circle', {
          class: 'ann-shape',
          cx: cx,
          cy: cy,
          r: 5,
          fill: colors.stroke,
          stroke: '#ffffff',
          'stroke-width': 1.5,
        }));
        labelX = fx;
        labelY = fy - 30;
      } else if (item.kind === 'label') {
        svg.appendChild(svgEl('circle', {
          class: 'ann-shape',
          cx: cx,
          cy: cy,
          r: 6,
          fill: colors.stroke,
          stroke: '#ffffff',
          'stroke-width': 2,
        }));
        labelY = cy - 36;
      } else {
        // Default: circle / oval around the control.
        var rx = bw / 2 + 10;
        var ry = bh / 2 + 8;
        svg.appendChild(svgEl('ellipse', {
          class: 'ann-shape',
          cx: cx,
          cy: cy,
          rx: rx,
          ry: ry,
          fill: colors.fill,
          stroke: colors.stroke,
          'stroke-width': 3.2,
        }));
        labelY = cy - ry - 32;
      }

      if (item.label && typeof item.label === 'string') {
        var badge = document.createElement('div');
        badge.className = 'ann-label';
        badge.style.setProperty('--ann-color', colors.stroke);
        badge.textContent = item.label;
        var clampedX = Math.max(80, Math.min(W - 80, labelX));
        var clampedY = labelY < 8 ? Math.min(H - 34, cy + bh / 2 + 14) : Math.min(H - 34, labelY);
        badge.style.left = clampedX + 'px';
        badge.style.top = clampedY + 'px';
        labels.appendChild(badge);
      }
    }
  }

  function setAnnotations(list, ttlMs) {
    clearAnnotationTimers();
    var svg = document.getElementById('annotations');
    var labels = document.getElementById('labels');
    if (svg) svg.classList.remove('fading');
    if (labels) labels.classList.remove('fading');
    currentAnnotations = Array.isArray(list) ? list : [];
    renderAnnotations();
    if (!currentAnnotations.length) return;
    var ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 8000;
    fadeTimer = setTimeout(function () {
      if (svg) svg.classList.add('fading');
      if (labels) labels.classList.add('fading');
    }, Math.max(300, ttl - 340));
    clearTimer = setTimeout(clearAnnotations, ttl);
  }

  // The marker follows the real pointer; the main process sends its place in
  // this window's own pixels (electron/native/desktopIndicator.ts).
  var dot = document.getElementById('agent-dot');
  var dotLabel = document.getElementById('agent-dot-label');
  window.__spacronCursor = function (x, y, label) {
    if (!dot) return;
    if (x === null || x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
      dot.style.display = 'none';
      return;
    }
    dot.style.display = 'block';
    dot.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    if (dotLabel.textContent !== label) dotLabel.textContent = label;
  };

  window.addEventListener('resize', function () {
    if (currentAnnotations.length) renderAnnotations();
  });

  function apply(data) {
    if (data === null) {
      if (dot) dot.style.display = 'none';
      clearAnnotations();
      return;
    }
    if (!data || typeof data !== 'object') return;
    if (data.pointer) point(data.pointer);
    if (Array.isArray(data.annotations)) setAnnotations(data.annotations, data.annotationsTtlMs);
  }
  window.__spacronIndicator = apply;
  try {
    if (location.hash.length > 1) apply(JSON.parse(decodeURIComponent(location.hash.slice(1))));
  } catch (e) {
    // A bad fragment draws nothing; the next update replaces it.
  }
})();
