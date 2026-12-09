import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
  type McpUiStyles,
  type McpUiTheme,
} from "@modelcontextprotocol/ext-apps";

export type ThemeMode = McpUiTheme;

export const THEME_STORAGE_KEY = "gf-studio-theme-pref";

const KNOWN_HOST_COLOR_KEYS: readonly string[] = [
  "--color-background-primary",
  "--color-background-secondary",
  "--color-background-tertiary",
  "--color-background-inverse",
  "--color-background-ghost",
  "--color-background-info",
  "--color-background-danger",
  "--color-background-success",
  "--color-background-warning",
  "--color-background-disabled",
  "--color-text-primary",
  "--color-text-secondary",
  "--color-text-tertiary",
  "--color-text-inverse",
  "--color-text-ghost",
  "--color-text-info",
  "--color-text-danger",
  "--color-text-success",
  "--color-text-warning",
  "--color-text-disabled",
  "--color-border-primary",
  "--color-border-secondary",
  "--color-border-tertiary",
  "--color-border-inverse",
  "--color-border-ghost",
  "--color-border-info",
  "--color-border-danger",
  "--color-border-success",
  "--color-border-warning",
  "--color-border-disabled",
  "--color-ring-primary",
  "--color-ring-secondary",
  "--color-ring-inverse",
  "--color-ring-info",
  "--color-ring-danger",
  "--color-ring-success",
  "--color-ring-warning",
];

let hostTheme: ThemeMode | undefined;
let hostVariables: McpUiStyles | undefined;
const appliedHostVarKeys = new Set<string>();
let effectiveTheme: ThemeMode = resolveFallbackTheme();
const listeners = new Set<(theme: ThemeMode) => void>();

function isValidTheme(val: unknown): val is ThemeMode {
  return val === "light" || val === "dark";
}

function getSystemPreferredTheme(): ThemeMode {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      return "dark";
    }
  } catch {
    // ignore matchMedia failures in restricted environments
  }
  return "light";
}

export function readStoredThemePref(): ThemeMode | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isValidTheme(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredThemePref(theme: ThemeMode | null): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (theme === null) {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // ignore sandboxed iframe localStorage errors
  }
}

function resolveFallbackTheme(): ThemeMode {
  return readStoredThemePref() ?? getSystemPreferredTheme();
}

function syncDocumentRootTheme(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  applyDocumentTheme(theme);
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function stripAppliedHostVariables(): void {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  for (const key of KNOWN_HOST_COLOR_KEYS) {
    style.removeProperty(key);
  }
  for (const key of appliedHostVarKeys) {
    style.removeProperty(key);
  }
  appliedHostVarKeys.clear();
  if (hostVariables) {
    for (const key of Object.keys(hostVariables)) {
      if (key.startsWith("--color-")) {
        style.removeProperty(key);
      }
    }
  }
}

function applyNonColorHostVariables(variables: McpUiStyles): void {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  for (const [key, val] of Object.entries(variables)) {
    if (!key.startsWith("--color-") && val !== undefined) {
      style.setProperty(key, val);
      appliedHostVarKeys.add(key);
    }
  }
}

function syncHostVariablesWithConflictGuard(nextEffectiveTheme: ThemeMode): void {
  stripAppliedHostVariables();
  if (!hostVariables) return;

  const hasConflict = Boolean(hostTheme && nextEffectiveTheme !== hostTheme);
  if (hasConflict) {
    applyNonColorHostVariables(hostVariables);
    return;
  }

  applyHostStyleVariables(hostVariables);
  for (const [key, val] of Object.entries(hostVariables)) {
    if (val !== undefined) {
      appliedHostVarKeys.add(key);
    }
  }
}

function applySafeAreaInsets(ctx?: McpUiHostContext): void {
  if (typeof document === "undefined" || !ctx?.safeAreaInsets) return;
  const s = document.documentElement.style;
  const { top, right, bottom, left } = ctx.safeAreaInsets;
  if (Number.isFinite(top)) s.setProperty("--safe-top", `${top}px`);
  if (Number.isFinite(right)) s.setProperty("--safe-right", `${right}px`);
  if (Number.isFinite(bottom)) s.setProperty("--safe-bottom", `${bottom}px`);
  if (Number.isFinite(left)) s.setProperty("--safe-left", `${left}px`);
}

function notifyThemeListeners(theme: ThemeMode): void {
  for (const cb of listeners) {
    try {
      cb(theme);
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Initial host context application (from `app.getHostContext()` on startup):
 * Preserves a valid persisted `localStorage` manual override if present;
 * otherwise initializes from `ctx.theme` or `prefers-color-scheme`.
 * Applies Conflict Guard for `hostVariables`.
 */
export function applyInitialHostContext(ctx?: McpUiHostContext): ThemeMode {
  if (ctx && typeof ctx === "object") {
    if (isValidTheme(ctx.theme)) {
      hostTheme = ctx.theme;
    }
    if (ctx.styles?.variables) {
      hostVariables = { ...ctx.styles.variables } as McpUiStyles;
    }
    if (ctx.styles?.css?.fonts) {
      applyHostFonts(ctx.styles.css.fonts);
    }
    applySafeAreaInsets(ctx);
  }

  const stored = readStoredThemePref();
  effectiveTheme = stored ?? hostTheme ?? getSystemPreferredTheme();

  syncDocumentRootTheme(effectiveTheme);
  syncHostVariablesWithConflictGuard(effectiveTheme);
  notifyThemeListeners(effectiveTheme);
  return effectiveTheme;
}

/**
 * Live host context change handler (`app.onhostcontextchanged`):
 * When `ctx.theme` is provided, clears any manual `localStorage` override and
 * adopts `ctx.theme` immediately so live host theme switches take effect immediately.
 */
export function applyLiveHostContextChange(ctx?: McpUiHostContext): ThemeMode {
  if (!ctx || typeof ctx !== "object") return effectiveTheme;

  const themeChanged = isValidTheme(ctx.theme) && ctx.theme !== hostTheme;
  if (isValidTheme(ctx.theme)) {
    hostTheme = ctx.theme;
    writeStoredThemePref(null);
    effectiveTheme = ctx.theme;
  }
  if (themeChanged) {
    hostVariables = ctx.styles?.variables
      ? ({ ...ctx.styles.variables } as McpUiStyles)
      : undefined;
  } else if (ctx.styles?.variables) {
    hostVariables = { ...ctx.styles.variables } as McpUiStyles;
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
  applySafeAreaInsets(ctx);

  syncDocumentRootTheme(effectiveTheme);
  syncHostVariablesWithConflictGuard(effectiveTheme);
  notifyThemeListeners(effectiveTheme);
  return effectiveTheme;
}

/**
 * Manual theme toggle (`#btn-toggle-theme`):
 * Switches `light` <-> `dark`, persists preference in `localStorage`, updates
 * `document.documentElement` (`data-theme`, `color-scheme`, `.dark`), and
 * enforces the host CSS variable Conflict Guard.
 */
export function toggleManualTheme(): ThemeMode {
  const next: ThemeMode = effectiveTheme === "dark" ? "light" : "dark";
  effectiveTheme = next;
  writeStoredThemePref(next);
  syncDocumentRootTheme(next);
  syncHostVariablesWithConflictGuard(next);
  notifyThemeListeners(next);
  return next;
}

export function getEffectiveTheme(): ThemeMode {
  return effectiveTheme;
}

export function initializePreConnectTheme(): ThemeMode {
  effectiveTheme = resolveFallbackTheme();
  syncDocumentRootTheme(effectiveTheme);
  return effectiveTheme;
}

export function subscribeThemeChange(listener: (theme: ThemeMode) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
