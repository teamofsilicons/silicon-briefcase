import { useEffect, useState } from "react";

/**
 * A photo's address, or nothing once it turns out not to load, so initials show instead of a broken picture. A photo drawn by
 * the server can fail before React is there to hear it, so this asks for it again (from the browser's cache when it works).
 */
export function usePhoto(src: string | null | undefined): string | undefined {
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!src) return;
    const image = new Image();
    image.onerror = () => setFailed(src);
    image.src = src;
    return () => { image.onerror = null; };
  }, [src]);
  return src && failed !== src ? src : undefined;
}
