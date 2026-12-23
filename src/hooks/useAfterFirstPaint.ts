import { startTransition, useEffect, useState } from 'react';

/** False for the first frame of the component, so what is above it reaches the screen first. */
export function useAfterFirstPaint(): boolean {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    const show = () => startTransition(() => setPainted(true));
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The frame callback runs before the paint, a task queued from it runs after.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(show);
    });
    // Background tabs get no frames; their content must still be complete.
    const fallback = setTimeout(show, 1_000);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      clearTimeout(fallback);
    };
  }, []);
  return painted;
}
