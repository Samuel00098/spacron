import { lazy, memo, Suspense } from 'react';

// Lazy boundary for PreviewPanel — the React lazy boundary for
// dynamic import. Loaded on demand; renders nothing until ready.
const PreviewPanel = lazy(() => import('./PreviewPanel.tsx'));

// The shell changes size on expand. CSS resizes the live page directly;
// the preview subscribes to its own tab and navigation changes.
export default memo(function PreviewPanelLazy() {
  return (
    <Suspense fallback={null}>
      <PreviewPanel />
    </Suspense>
  );
});
