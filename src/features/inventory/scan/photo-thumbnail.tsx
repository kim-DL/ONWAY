/* eslint-disable @next/next/no-img-element -- Session-owned local camera frames. */
import { useEffect, useRef, useState } from "react";
import { registerPrivateBlobUrl, forgetPrivateBlobUrl } from "@/features/auth/private-client-state";

export function Thumbnail({ file, label, original = file }: { file: File; label: string; original?: Blob | undefined }) {
  const element = useRef<HTMLImageElement>(null);
  const [unreadable, setUnreadable] = useState<Blob>();
  const source = original === unreadable ? file : original;
  useEffect(() => {
    const url = registerPrivateBlobUrl(URL.createObjectURL(source));
    if (element.current) element.current.src = url;
    return () => forgetPrivateBlobUrl(url);
  }, [source]);
  return <img ref={element} alt={label} onError={() => setUnreadable(original)} />;
}
