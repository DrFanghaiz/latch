import { useState } from "react";
import { AppWindow } from "lucide-react";
import "./AppIcon.css";

interface AppIconProps {
  dataUrl?: string;
  name?: string;
  alt?: string;
  size?: number;
}

export function AppIcon(props: AppIconProps) {
  // Reset both the image and its load state when a row switches applications.
  return <IconSource key={props.dataUrl} {...props} />;
}

function IconSource({ dataUrl, name, alt = "", size = 24 }: AppIconProps) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const pair = size >= 22 && name?.match(/^\s*([a-z0-9])[a-z0-9]*\s+([a-z0-9])/i);
  const mark = pair ? pair[1] + pair[2] : name?.match(/[\p{L}\p{N}]/u)?.[0];

  return (
    <span
      className="das-app-icon-slot"
      style={{ width: size, height: size, fontSize: size }}
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
      aria-hidden={!alt}
    >
      {state !== "ready" && (
        <span className="das-app-fallback" data-mark={mark}>
          {!mark && <AppWindow size={Math.round(size * 0.62)} strokeWidth={1.75} />}
        </span>
      )}
      {dataUrl && state !== "failed" && (
        <img
          src={dataUrl}
          alt=""
          loading="lazy"
          decoding="async"
          className="das-app-icon"
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
        />
      )}
    </span>
  );
}
