import { useId } from "react";

// The colors are sampled from the logo's sky, assets/logo/sky-crop.png after its blur.
export function SendButtonSkyArt() {
  const idPrefix = useId().replaceAll(":", "");
  const skyId = `${idPrefix}-send-sky`;
  const horizonId = `${idPrefix}-send-horizon`;
  const cloudId = `${idPrefix}-send-cloud`;

  return (
    <svg
      data-send-art="sky"
      className="h-full w-full"
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 32 32"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          id={skyId}
          x1="3.2"
          y1="34.25"
          x2="28.8"
          y2="-2.25"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#96696c" />
          <stop offset="0.48" stopColor="#807a86" />
          <stop offset="0.78" stopColor="#697d8d" />
        </linearGradient>
        <linearGradient id={horizonId} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#b2615d" />
          <stop offset="0.28" stopColor="#ac706f" stopOpacity="0.9" />
          <stop offset="0.58" stopColor="#ac706f" stopOpacity="0" />
        </linearGradient>
        <radialGradient
          id={cloudId}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(7.04 13.44) scale(19.2 13.44)"
        >
          <stop offset="0" stopColor="#a97375" />
          <stop offset="1" stopColor="#a97375" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="32" height="32" fill={`url(#${skyId})`} />
      <rect width="32" height="32" fill={`url(#${horizonId})`} />
      <rect width="32" height="32" fill={`url(#${cloudId})`} />
    </svg>
  );
}
