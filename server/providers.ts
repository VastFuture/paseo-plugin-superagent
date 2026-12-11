export interface ProviderSnapshotEntryLike {
  provider: string;
  enabled?: boolean;
  status?: string;
  models?: ReadonlyArray<{ id: string; isDefault?: boolean; thinkingOptions?: ReadonlyArray<{ id: string }> | null }> | null;
  modes?: ReadonlyArray<{ id: string }> | null;
}
export type ProviderThinkingEntryLike = ProviderSnapshotEntryLike;

export function validateProviderThinkingOption(selection: string, thinkingOptionId: string, entries: ReadonlyArray<ProviderThinkingEntryLike>): void {
  if (!thinkingOptionId) return;
  const [provider, modelId] = selection.split("/");
  const entry = entries.find((c) => c.provider === provider);
  if (!entry || entry.status !== "ready" || !entry.models) return;
  const candidates = modelId ? entry.models.filter((m) => m.id === modelId) : entry.models;
  if (modelId && !candidates.length) return;
  const reported = candidates.filter((m) => Array.isArray(m.thinkingOptions));
  if (!reported.length || reported.some((m) => m.thinkingOptions!.some((o) => o.id === thinkingOptionId))) return;
  const available = [...new Set(reported.flatMap((m) => m.thinkingOptions!.map((o) => o.id)))].join(", ") || "none";
  throw new Error(`thinking option "${thinkingOptionId}" is not offered by provider "${selection}" (available: ${available})`);
}

export function validateProviderMode(selection: string, modeId: string, entries: ReadonlyArray<ProviderSnapshotEntryLike>): void {
  if (!modeId) return;
  const provider = selection.split("/", 1)[0];
  const entry = entries.find((c) => c.provider === provider);
  if (!entry || entry.status !== "ready" || !entry.modes) return;
  if (!entry.modes.some((m) => m.id === modeId)) {
    throw new Error(`mode "${modeId}" is not offered by provider "${provider}" (available: ${entry.modes.map((m) => m.id).join(", ") || "none"})`);
  }
}

export type ProviderSelectionResult = { selection: string; note?: string } | { error: string };

export function resolveProviderSelection(raw: string, entries: ReadonlyArray<ProviderSnapshotEntryLike>): ProviderSelectionResult {
  const trimmed = raw.trim();
  const sep = trimmed.indexOf("/");
  const provider = (sep === -1 ? trimmed : trimmed.slice(0, sep)).trim();
  const model = sep === -1 ? "" : trimmed.slice(sep + 1).trim();
  if (!provider) return { error: `expected "provider/model", got "${trimmed}"` };
  const entry = entries.find((c) => c.provider === provider);
  if (!entry) return { error: `provider "${provider}" is not available on this host (known: ${entries.map((c) => c.provider).join(", ") || "none"})` };
  if (entry.enabled === false) return { error: `provider "${provider}" is disabled on this host` };
  const models = entry.models ?? [];
  if (!models.length) {
    return model ? { selection: `${provider}/${model}` }
      : { error: `provider "${provider}" reports no models (status: ${entry.status ?? "unknown"}); set it as "provider/model"` };
  }
  if (!model) return { selection: `${provider}/${(models.find((c) => c.isDefault) ?? models[0]).id}` };
  if (models.some((c) => c.id === model)) return { selection: `${provider}/${model}` };
  const collapsed = model.replace(/\\{2,}/g, "\\");
  if (collapsed !== model && models.some((c) => c.id === collapsed)) {
    return { selection: `${provider}/${collapsed}`, note: `model "${model}" normalized to "${collapsed}" (collapsed escaped backslashes)` };
  }
  return { error: `model "${model}" is not offered by provider "${provider}" (available: ${models.map((c) => c.id).join(", ")})` };
}

export function matchWorkerProfile(
  requested: string | null | undefined,
  profiles: ReadonlyArray<{ name: string }>,
  defaultName = "default",
): { profile: string | null; note: string | null } {
  const wanted = requested?.trim().toLowerCase() ?? "";
  if (!wanted || wanted === defaultName) return { profile: null, note: null };
  const match = profiles.find((p) => p.name === wanted);
  if (match) return { profile: match.name, note: null };
  const raw = (requested ?? "").trim();
  const shown = raw.length > 40 ? `${raw.slice(0, 39)}…` : raw;
  return { profile: null, note: `unknown worker profile "${shown}" (configured: ${profiles.map((p) => p.name).join(", ") || "none"}); used the default worker` };
}
