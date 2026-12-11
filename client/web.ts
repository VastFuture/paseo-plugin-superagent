import { Platform } from "react-native";

interface BrowserHost {
  localStorage?: { getItem(key: string): string | null };
  matchMedia?(query: string): {
    matches: boolean;
    addEventListener(type: "change", listener: () => void): void;
    removeEventListener(type: "change", listener: () => void): void;
  };
}

const browser = globalThis as unknown as BrowserHost;

export function readWebSendShortcut(): "enter" | "mod-enter" {
  if (Platform.OS !== "web") return "enter";
  try {
    for (const key of ["@paseo:app-settings", "@paseo:settings"]) {
      const raw = browser.localStorage?.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { sendShortcut?: unknown } | null;
      if (parsed?.sendShortcut === "enter" || parsed?.sendShortcut === "mod-enter") return parsed.sendShortcut;
    }
  } catch {}
  return "enter";
}

export function subscribeWebReducedMotion(onChange: (reduced: boolean) => void): () => void {
  if (Platform.OS !== "web" || typeof browser.matchMedia !== "function") return () => {};
  const q = browser.matchMedia("(prefers-reduced-motion: reduce)");
  const update = () => onChange(q.matches);
  update();
  q.addEventListener("change", update);
  return () => q.removeEventListener("change", update);
}

type Animatable = { animate?: (frames: Record<string, unknown>[], options: Record<string, unknown>) => { startTime: number | null; cancel(): void } } | null;

export function startWebAnimation(node: unknown, frames: Record<string, unknown>[], options: Record<string, unknown>): (() => void) | undefined {
  if (Platform.OS !== "web") return;
  const anim = (node as Animatable)?.animate?.(frames, options);
  if (!anim) return;
  anim.startTime = 0;
  return () => anim.cancel();
}

export function startWebPulse(node: unknown) {
  return startWebAnimation(node, [{ opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }], { duration: 1200, iterations: Infinity, easing: "cubic-bezier(0.33, 1, 0.68, 1)" });
}

export function startWebRotation(node: unknown) {
  return startWebAnimation(node, [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 900, iterations: Infinity });
}
