export interface TypeStep { size: number; lineHeight: number }

export const TYPE = {
  label: { size: 13, lineHeight: 18 },
  meta: { size: 12, lineHeight: 16 },
  caption: { size: 12, lineHeight: 16 },
  button: { size: 13, lineHeight: 18 },
  body: { size: 14, lineHeight: 20 },
  title: { size: 16, lineHeight: 22 },
  stat: { size: 20, lineHeight: 26 },
  captionRead: { size: 12, lineHeight: 18 },
  labelRead: { size: 13, lineHeight: 20 },
  bodyRead: { size: 14, lineHeight: 22 },
} as const satisfies Record<string, TypeStep>;

export const even = (value: number): number => 2 * Math.round(value / 2);

export interface ProseScale { body: TypeStep; secondary: TypeStep; small: TypeStep }
export function proseScale(b: number): ProseScale {
  const base = Math.round(b);
  const body = { size: base, lineHeight: even(1.5 * base) };
  return { body, secondary: { size: base - 1, lineHeight: body.lineHeight - 2 }, small: { size: base - 2, lineHeight: body.lineHeight - 4 } };
}

export const bubbleStep = (b: number): TypeStep => ({ size: Math.round(b), lineHeight: Math.round(Math.round(b) * 1.4) });

interface Rgba { r: number; g: number; b: number; a: number }

export function parseColor(color: string): Rgba | null {
  const v = color.trim();
  if (v.startsWith("#")) {
    let hex = v.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return null;
    const ch = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
    return { r: ch(0), g: ch(2), b: ch(4), a: hex.length === 8 ? ch(6) / 255 : 1 };
  }
  const body = /^rgba?\(([^)]+)\)$/i.exec(v)?.[1];
  if (!body) return null;
  const [r, g, b, a = 1] = body.split(/[\s,/]+/).filter(Boolean).map(Number);
  return [r, g, b, a].some((n) => n === undefined || Number.isNaN(n)) ? null : { r, g, b, a };
}

export function mix(from: string, to: string, t: number): string {
  const a = parseColor(from), b = parseColor(to);
  if (!a || !b) return from;
  const ch = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
  return `#${ch(a.r, b.r)}${ch(a.g, b.g)}${ch(a.b, b.b)}`;
}

export function withAlpha(color: string, alpha: number): string {
  const c = parseColor(color);
  return c ? `rgba(${c.r}, ${c.g}, ${c.b}, ${Number((c.a * Math.min(1, Math.max(0, alpha))).toFixed(3))})` : color;
}

export function isDarkColor(color: string): boolean {
  const c = parseColor(color);
  return !c || (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255 < 0.5;
}

function luminance(color: string): number {
  const c = parseColor(color) ?? { r: 0, g: 0, b: 0, a: 1 };
  const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function readableOn(hue: string, backgrounds: readonly string[], toward: string, min = 4.5): string {
  const start = mix(hue, hue, 0);
  const grounds = backgrounds.map((g) => mix(g, g, 0)).filter((g) => /^#[0-9a-f]{6}$/i.test(g));
  if (!/^#[0-9a-f]{6}$/i.test(start) || !grounds.length) return hue;
  for (let step = 0; step <= 20; step++) {
    const color = step === 0 ? start : mix(start, toward, step / 20);
    if (grounds.every((g) => contrastRatio(color, g) >= min)) return color;
  }
  return mix(start, toward, 1);
}

export const STATUS_DOT = {
  light: { running: "#268ae0", warning: "#b37824", success: "#299f51", danger: "#f12e2f" },
  dark: { running: "#5caaf6", warning: "#db932e", success: "#35c264", danger: "#f7796d" },
} as const;
