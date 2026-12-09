import * as React from "react";

export const StudioLogo: React.FC = () => (
  <svg
    id="studio-logo"
    viewBox="0 0 128 128"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="gf-studio-grad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#18181b" />
        <stop offset="100%" stopColor="#27272a" />
      </linearGradient>
    </defs>
    <rect
      x="10"
      y="10"
      width="108"
      height="108"
      rx="28"
      fill="url(#gf-studio-grad)"
      stroke="rgba(255,255,255,0.12)"
      strokeWidth="1.5"
    />
    <path d="M40 42h48v10H52v14h28v10H52v22H40V42z" fill="#ffffff" />
    <circle cx="86" cy="86" r="8.5" fill="#60a5fa" />
  </svg>
);

const RATIO_RECTS: Record<string, { x: number; y: number; w: number; h: number; rx: number }> = {
  "8:1": { x: 1.5, y: 6.75, w: 13, h: 2.5, rx: 1.1 },
  "4:1": { x: 1.5, y: 6, w: 13, h: 4, rx: 1.3 },
  "21:9": { x: 1.5, y: 5, w: 13, h: 6, rx: 1.5 },
  "16:9": { x: 2, y: 4.5, w: 12, h: 7, rx: 1.5 },
  "3:2": { x: 2, y: 4, w: 12, h: 8, rx: 1.5 },
  "4:3": { x: 2.25, y: 3.5, w: 11.5, h: 9, rx: 1.5 },
  "5:4": { x: 2.5, y: 3.25, w: 11, h: 9.5, rx: 1.5 },
  "1:1": { x: 3, y: 3, w: 10, h: 10, rx: 1.6 },
  "4:5": { x: 3.25, y: 2.5, w: 9.5, h: 11, rx: 1.5 },
  "3:4": { x: 3.5, y: 2.25, w: 9, h: 11.5, rx: 1.5 },
  "2:3": { x: 4, y: 2, w: 8, h: 12, rx: 1.5 },
  "9:16": { x: 4.5, y: 2, w: 7, h: 12, rx: 1.5 },
  "1:4": { x: 6, y: 1.5, w: 4, h: 13, rx: 1.3 },
  "1:8": { x: 6.75, y: 1.5, w: 2.5, h: 13, rx: 1.1 },
};

export const RatioIcon: React.FC<{ ratio: string; size?: number }> = ({
  ratio,
  size = 15,
}) => {
  const box = RATIO_RECTS[ratio] || RATIO_RECTS["16:9"];
  return (
    <svg
      className="ratio-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={box.rx} />
    </svg>
  );
};
