import { AppWindow } from "lucide-react";

interface AppIconProps {
  dataUrl?: string;
  alt?: string;
  size?: number;
}

export function AppIcon({ dataUrl, alt = "", size = 24 }: AppIconProps) {
  if (dataUrl) {
    return (
      <img
        src={dataUrl}
        alt={alt}
        className="das-app-icon"
        style={{ width: size, height: size }}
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
