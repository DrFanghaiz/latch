import { useEffect, useState } from "react";
import { AppWindow } from "lucide-react";

interface AppIconProps {
  dataUrl?: string;
  alt?: string;
  size?: number;
}

export function AppIcon({ dataUrl, alt = "", size = 24 }: AppIconProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (failedSrc && failedSrc !== dataUrl) {
      setFailedSrc(null);
    }
  }, [dataUrl, failedSrc]);

  if (dataUrl && failedSrc !== dataUrl) {
    return (
      <img
        src={dataUrl}
        alt={alt}
        loading="lazy"
        decoding="async"
        className="das-app-icon"
        style={{ width: size, height: size }}
        onError={() => setFailedSrc(dataUrl)}
      />
    );
  }
  return (
    <span
      className="das-app-fallback"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <AppWindow size={Math.round(size * 0.58)} strokeWidth={1.75} />
    </span>
  );
}
