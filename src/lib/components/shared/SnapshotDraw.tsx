import ImageViewer from './ImageViewer';
import { useStore } from '$lib/react/useStore';
import { snapshotToDraw } from '$lib/services/snapshots';

/** The step between taking a SnapShot and adding it to the chat: draw on it, or not. */
export default function SnapshotDraw() {
  const pending = useStore(snapshotToDraw);
  if (!pending) return null;
  return (
    <ImageViewer
      key={pending.snapshot.path}
      images={[{ src: pending.snapshot.dataUrl, name: pending.snapshot.title || pending.snapshot.name }]}
      onClose={() => pending.finish(null)}
      onAddToChat={(png) => pending.finish({ png })}
    />
  );
}
