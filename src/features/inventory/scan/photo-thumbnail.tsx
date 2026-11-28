/* eslint-disable @next/next/no-img-element -- Session-owned local camera frames. */
import { useEffect, useRef } from "react";
import { registerPrivateBlobUrl, forgetPrivateBlobUrl } from "@/features/auth/private-client-state";

export function Thumbnail({ file, label }: { file: File; label: string }) {
  const element = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const next = registerPrivateBlobUrl(URL.createObjectURL(file));
    if (element.current) element.current.src = next;
    return () => forgetPrivateBlobUrl(next);
  }, [file]);
  return <img ref={element} alt={label} />;
}
