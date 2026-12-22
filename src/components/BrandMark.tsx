import { useId } from "react";

interface BrandMarkProps {
  size?: number;
}

export function BrandMark({ size = 30 }: BrandMarkProps) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: "block" }}
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="28" y1="16" x2="228" y2="244" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3F7AE4" />
          <stop offset="50%" stopColor="#2A62C8" />
          <stop offset="100%" stopColor="#1C479A" />
        </linearGradient>
        <linearGradient id={`${uid}-file`} x1="54" y1="44" x2="156" y2="184" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.54" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.30" />
        </linearGradient>
        <linearGradient id={`${uid}-tile`} x1="104" y1="98" x2="202" y2="206" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#ECF3FE" />
        </linearGradient>
        <clipPath id={`${uid}-clip`}>
          <path d="M70 46 H125 C129 46 132.8 47.6 135.6 50.4 L157.6 72.4 C160.4 75.2 162 79 162 83 V166 C162 177.6 152.6 187 141 187 H70 C58.4 187 49 177.6 49 166 V67 C49 55.4 58.4 46 70 46 Z" />
        </clipPath>
        <filter id={`${uid}-sh`} x="78" y="84" width="156" height="160" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="9" stdDeviation="10" floodColor="#0B204B" floodOpacity="0.30" />
        </filter>
      </defs>
      <rect x="12" y="12" width="232" height="232" rx="56" fill={`url(#${uid}-bg)`} />
      <rect x="13.5" y="13.5" width="229" height="229" rx="54.5" stroke="#FFFFFF" strokeOpacity="0.22" strokeWidth="3" />
      <g clipPath={`url(#${uid}-clip)`}>
        <rect x="48" y="45" width="116" height="144" fill={`url(#${uid}-file)`} />
        <path d="M128 45 H164 V81 H139 C132.9 81 128 76.1 128 70 V45 Z" fill="#FFFFFF" fillOpacity="0.30" />
      </g>
      <path
        d="M70 47.25 H125 C128.65 47.25 132.15 48.7 134.72 51.28 L156.72 73.28 C159.3 75.85 160.75 79.35 160.75 83 V166 C160.75 176.9 151.9 185.75 141 185.75 H70 C59.1 185.75 50.25 176.9 50.25 166 V67 C50.25 56.1 59.1 47.25 70 47.25 Z"
        stroke="#FFFFFF"
        strokeOpacity="0.44"
        strokeWidth="2.5"
      />
      <g filter={`url(#${uid}-sh)`}>
        <rect x="100" y="99" width="108" height="108" rx="29" fill={`url(#${uid}-tile)`} />
      </g>
      <path
        d="M129 154.5 L146.5 171.5 L181 135.5"
        stroke="#245AC0"
        strokeWidth="15.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
