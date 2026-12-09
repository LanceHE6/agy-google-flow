import * as React from "react";
import type { ThemeMode } from "../../lib/theme";

export interface AmbientShaderProps {
  theme: ThemeMode;
}

/**
 * Pure CSS minimal surface tint (zero WebGL/GPU driver cost, respecting
 * Minimalism & Swiss Style performance guidance and prefers-reduced-motion).
 */
export const AmbientShader: React.FC<AmbientShaderProps> = ({ theme }) => {
  const gradient =
    theme === "dark"
      ? "radial-gradient(ellipse 70% 45% at 20% 0%, rgba(255, 255, 255, 0.025), transparent 65%)"
      : "radial-gradient(ellipse 70% 45% at 20% 0%, rgba(9, 9, 11, 0.018), transparent 65%)";

  return (
    <div className="studio-ambient-layer pointer-events-none" aria-hidden="true">
      <div className="h-full w-full" style={{ background: gradient }} />
    </div>
  );
};
