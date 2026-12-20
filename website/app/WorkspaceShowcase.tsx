'use client';

import { useEffect, useRef } from 'react';

export default function WorkspaceShowcase() {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < 0.5) return;
      observer.disconnect();
      // Native controls remain available if the browser blocks autoplay.
      if (!video.played.length) void video.play().catch(() => {});
    }, { threshold: 0.5 });
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="showcase-wrap" data-reveal="scale" style={{ ['--reveal-delay' as string]: '.65s' }}>
      <video
        ref={videoRef}
        className="terminal showcase-window"
        style={{ display: 'block', width: '100%', aspectRatio: '16 / 9' }}
        src="/spacron-walkthrough.mp4"
        aria-label="Spacron walkthrough"
        preload="metadata"
        muted
        loop
        playsInline
        controls
      />
    </div>
  );
}
