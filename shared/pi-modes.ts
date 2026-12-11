import { z } from "zod";

export const PI_PROVIDER = "pi";
export const PI_PERMISSION_MODE_ENV = "PI_PERMISSION_MODE";
export const PI_PERMISSION_MODES_PACKAGE = "pi-permission-modes";

export const PiPermissionModeSchema = z.object({ id: z.string().min(1), label: z.string().min(1) });
export type PiPermissionMode = z.infer<typeof PiPermissionModeSchema>;

export const PiPermissionModesSchema = z.object({
  available: z.boolean(),
  modes: z.array(PiPermissionModeSchema),
  defaultModeId: z.string().nullable(),
});
export type PiPermissionModes = z.infer<typeof PiPermissionModesSchema>;

export const UNAVAILABLE_PI_PERMISSION_MODES: PiPermissionModes = { available: false, modes: [], defaultModeId: null };
export const STOCK_PI_PERMISSION_MODES: readonly PiPermissionMode[] = [
  { id: "default", label: "Default" },
  { id: "plan", label: "Plan Mode" },
  { id: "build", label: "Build" },
  { id: "yolo", label: "YOLO" },
];

export const isPiProviderSelection = (selection: string): boolean => selection.split("/", 1)[0].trim() === PI_PROVIDER;

const UNSAFE = new Set(["__proto__", "constructor", "prototype"]);
const usableId = (id: string) => id.length > 0 && id.length <= 200 && !/\s/.test(id) && !UNSAFE.has(id);

function modeLabel(def: unknown): string | null {
  if (typeof def === "string" && def.trim()) return def.trim();
  if (!def || typeof def !== "object") return null;
  const r = def as { label?: unknown; name?: unknown };
  return (typeof r.label === "string" && r.label.trim()) || (typeof r.name === "string" && r.name.trim()) || null;
}

function modeEntries(value: unknown): [string, unknown][] {
  if (Array.isArray(value)) {
    return value.flatMap((item): [string, unknown][] =>
      typeof item === "string" ? [[item, {}]]
        : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? [[(item as { id: string }).id, item]] : []);
  }
  return value && typeof value === "object" ? Object.entries(value).filter(([id]) => !UNSAFE.has(id)) : [];
}

export function normalizePiPermissionModes(raw: unknown): { modes: PiPermissionMode[]; defaultModeId: string | null } {
  const config = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const stockById = new Map(STOCK_PI_PERMISSION_MODES.map((m) => [m.id, m.label]));
  const overrides = new Map<string, string>();
  const declared: string[] = [];
  for (const [id, def] of modeEntries(config.modes)) {
    if (!usableId(id)) continue;
    if (!declared.includes(id)) declared.push(id);
    overrides.set(id, modeLabel(def) ?? stockById.get(id) ?? id);
  }
  const modes: PiPermissionMode[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (seen.has(id) || (!overrides.has(id) && !stockById.has(id))) return;
    seen.add(id);
    modes.push({ id, label: overrides.get(id) ?? stockById.get(id) ?? id });
  };
  if (Array.isArray(config.cycleOrder)) {
    for (const id of config.cycleOrder) if (typeof id === "string") push(id);
  }
  for (const m of STOCK_PI_PERMISSION_MODES) push(m.id);
  for (const id of declared) push(id);
  const requested = typeof config.defaultMode === "string" ? config.defaultMode : "";
  return { modes, defaultModeId: modes.some((m) => m.id === requested) ? requested : (modes[0]?.id ?? null) };
}
