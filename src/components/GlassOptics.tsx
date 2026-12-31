import { memo, useEffect } from "react";

// Red and green are the horizontal and vertical sampling offsets. The flat
// centre stays neutral. Only the curved rim pulls the backdrop inwards.
function edgeMap(width: number, height: number) {
  const ramps = ["x", "y"].map((axis, i) => {
    const size = i ? height : width;
    return `<linearGradient id="${axis}" x2="${1 - i}" y2="${i}">
      <stop stop-color="${i ? "#80ff00" : "#ff8000"}"/>
      <stop offset="${3 / size}" stop-color="${i ? "#80a800" : "#a88000"}"/>
      <stop offset="${9 / size}" stop-color="#808000"/>
      <stop offset="${1 - 9 / size}" stop-color="#808000"/>
      <stop offset="${1 - 3 / size}" stop-color="${i ? "#805800" : "#588000"}"/>
      <stop offset="1" stop-color="${i ? "#800000" : "#008000"}"/>
    </linearGradient>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
    <defs>${ramps}</defs>
    <rect width="100%" height="100%" fill="url(#x)"/>
    <rect x="9" width="${width - 18}" height="100%" fill="url(#y)"/>
  </svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

const lenses = [
  { id: "rail", map: edgeMap(190, 645) },
  { id: "bar", map: edgeMap(1080, 50) },
];

export const GlassOptics = memo(function GlassOptics() {
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
    const surfaces = document.querySelectorAll<HTMLElement>(".lt-topbar, .lt-nav");
    let frame = 0;
    let pending: { surface: HTMLElement; x: number; y: number } | undefined;
    const reflect = (event: PointerEvent) => {
      if (motion.matches || event.pointerType !== "mouse" || document.documentElement.dataset.glass === "solid") return;
      pending = { surface: event.currentTarget as HTMLElement, x: event.clientX, y: event.clientY };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const { surface, x, y } = pending!;
        const bounds = surface.getBoundingClientRect();
        const position = `${Math.round(x - bounds.left)}px ${Math.round(y - bounds.top + surface.scrollTop)}px`;
        if (surface.style.getPropertyValue("--glint") !== position) surface.style.setProperty("--glint", position);
      });
    };
    surfaces.forEach((surface) => surface.addEventListener("pointermove", reflect));
    return () => {
      cancelAnimationFrame(frame);
      surfaces.forEach((surface) => surface.removeEventListener("pointermove", reflect));
    };
  }, []);

  return (
    <svg aria-hidden="true" width="0" height="0" style={{ position: "absolute" }}>
      <defs>
        {lenses.map(({ id, map }) => (
          <filter key={id} id={`glass-${id}`} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
            {/* Use the filter bounds. Percentage sizes resolve against the zero-size SVG in WebView. */}
            <feImage href={map} preserveAspectRatio="none" result="rim" />
            <feDisplacementMap in="SourceGraphic" in2="rim" xChannelSelector="R" yChannelSelector="G" scale="42" />
          </filter>
        ))}
      </defs>
    </svg>
  );
});
