import { Platform } from "react-native";

interface BrowserHost {
  localStorage?: { getItem(key: string): string | null; setItem?(key: string, value: string): void };
  matchMedia?(query: string): {
    matches: boolean;
    addEventListener(type: "change", listener: () => void): void;
    removeEventListener(type: "change", listener: () => void): void;
  };
}

const browser = globalThis as unknown as BrowserHost;

export interface PickedImage { data: string; mimeType: string; name?: string }

const HISTORY_PREFIX = "superagent:history:";
export function readWebHistory(key: string): string[] {
  if (Platform.OS !== "web") return [];
  try {
    const raw = browser.localStorage?.getItem(HISTORY_PREFIX + key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string").slice(-50) : [];
  } catch { return []; }
}

export function writeWebHistory(key: string, list: readonly string[]): void {
  if (Platform.OS !== "web") return;
  try { browser.localStorage?.setItem?.(HISTORY_PREFIX + key, JSON.stringify(list.slice(-50))); } catch {}
}

function readWebImage(file: unknown): Promise<PickedImage | null> {
  return new Promise((resolve) => {
    try {
      const Reader = (globalThis as { FileReader?: new () => {
        result: unknown; onload: (() => void) | null; onerror: (() => void) | null; readAsDataURL(blob: unknown): void;
      } }).FileReader;
      if (!Reader) { resolve(null); return; }
      const reader = new Reader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const comma = result.indexOf(",");
        const meta = comma >= 0 ? result.slice(5, comma) : "";
        const mimeType = meta.split(";")[0] || "";
        const data = comma >= 0 ? result.slice(comma + 1) : "";
        const name = (file as { name?: unknown } | null)?.name;
        if (!data || !mimeType.startsWith("image/")) { resolve(null); return; }
        resolve({ data, mimeType, ...(typeof name === "string" && name ? { name } : {}) });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    } catch { resolve(null); }
  });
}

export async function readWebImages(files: readonly unknown[]): Promise<PickedImage[]> {
  if (Platform.OS !== "web") return [];
  const images: PickedImage[] = [];
  for (const file of files) {
    const type = (file as { type?: unknown } | null)?.type;
    if (typeof type !== "string" || !type.startsWith("image/")) continue;
    const image = await readWebImage(file);
    if (image) images.push(image);
  }
  return images;
}

export function pickWebImages(): Promise<PickedImage[]> {
  if (Platform.OS !== "web") return Promise.resolve([]);
  const doc = (globalThis as {
    document?: {
      body?: { appendChild?(node: unknown): void };
      createElement?(tag: string): {
        type: string; accept: string; multiple: boolean; style: { display: string };
        files: readonly unknown[] | null; click(): void; remove?(): void;
        addEventListener(event: string, listener: () => void): void;
      };
    };
  }).document;
  if (!doc?.createElement) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = doc.createElement!("input");
    input.type = "file"; input.accept = "image/*"; input.multiple = true; input.style.display = "none";
    let settled = false;
    const cleanup = () => { try { input.remove?.(); } catch {} };
    const finish = (files: readonly unknown[]) => {
      if (settled) return; settled = true; cleanup();
      void readWebImages(files).then(resolve);
    };
    input.addEventListener("change", () => { void finish(Array.from(input.files ?? [])); });
    input.addEventListener("cancel", () => finish([]));
    try { doc.body?.appendChild?.(input); input.click(); } catch { finish([]); }
  });
}

export function subscribeWebImagePaste(enabled: boolean, onImages: (images: PickedImage[]) => void): () => void {
  if (Platform.OS !== "web" || !enabled) return () => {};
  const doc = (globalThis as {
    document?: {
      addEventListener?(event: string, listener: (event: unknown) => void): void;
      removeEventListener?(event: string, listener: (event: unknown) => void): void;
    };
  }).document;
  if (!doc?.addEventListener) return () => {};
  const handler = (event: unknown) => {
    const clipboard = (event as { clipboardData?: { items?: ArrayLike<{ type?: unknown; getAsFile?(): unknown }>; files?: ArrayLike<unknown> } })?.clipboardData;
    const files: unknown[] = [];
    if (clipboard?.items) {
      for (let i = 0; i < clipboard.items.length; i++) {
        const item = clipboard.items[i];
        if (typeof item?.type === "string" && item.type.startsWith("image/")) {
          const file = item.getAsFile?.();
          if (file) files.push(file);
        }
      }
    }
    if (!files.length && clipboard?.files) {
      for (let i = 0; i < clipboard.files.length; i++) {
        const file = clipboard.files[i];
        if (typeof (file as { type?: unknown })?.type === "string" && ((file as { type: string }).type).startsWith("image/")) files.push(file);
      }
    }
    if (!files.length) return;
    (event as { preventDefault?(): void }).preventDefault?.();
    void readWebImages(files).then((images) => { if (images.length) onImages(images); });
  };
  doc.addEventListener("paste", handler);
  return () => { try { doc.removeEventListener?.("paste", handler); } catch {} };
}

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
