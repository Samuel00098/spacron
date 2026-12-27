# Website motion layer: removed in the cobalt redesign

The scroll reveal engine (`ScrollFX.tsx`, `data-reveal`, the `html.js` gate, card
tilt) was removed on purpose in December 2026. The site has no scroll
animations: do not add `data-reveal` attributes, nothing reads them.

- The site is light only (`colorScheme: 'light'`). Next's built-in 404 follows
  the visitor's OS theme and turns the whole page black, so keep
  `website/app/not-found.tsx`.
- Full-bleed bands use `--bleed` and need `.page-clip`, or the page pans sideways.
- Related: [[website-logo-sync]].
