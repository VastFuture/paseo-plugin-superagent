import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginSurfaceProps, type SettingsState } from "@getpaseo/plugin/client";
import {
  Icon, ScrollView, SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSelect, SettingsSwitch, TextInput,
} from "@getpaseo/plugin/client/ui";
import { MAX_SPECULATIVE_TICKETS, type SuperagentSnapshot } from "../shared/model";
import {
  MAX_ROUTER_INSTRUCTIONS_CHARS, MAX_WORKER_PROFILES, NUMBER_LIMITS, parseAllowlist, settingsIssueText,
  superagentSettings, WORKER_PROFILE_NAME_HINT, type NumberSettingKey, type SuperagentSettingsValues, type WorkerProfile,
} from "../shared/settings";
import type { MessageKey, Translate } from "../shared/i18n";
import { superagentInferenceModelsRpc, type InferenceModel } from "../shared/rpc";
import { isPiProviderSelection, type PiPermissionModes } from "../shared/pi-modes";
import { useT } from "./i18n";
import { STATE_QUERY_KEY, usePiPermissionModes, useProviderSnapshot, type ProviderSnapshotEntry } from "./query";
import { fontSize, radius, space } from "./ui";
import { WeixinAccountPanel } from "./weixin-account";

export type SettingsTab = "general" | "models" | "rules" | "execution" | "im";
type Values = SuperagentSettingsValues;
type Ready = Extract<SettingsState<typeof superagentSettings.schema>, { status: "ready" }>;
type ProfileRow = WorkerProfile & { key: string };
type ProfileField = keyof WorkerProfile;
type ProfileErrors = Partial<Record<ProfileField, string>>[];
type FormValues = { [K in keyof Values]: K extends "workerProfiles" ? ProfileRow[] : Values[K] extends number ? string : Values[K] };
type FormErrors = Partial<Record<keyof Values, string>>;
type StringKey = { [K in keyof Values]: Values[K] extends string ? K : never }[keyof Values];
type BooleanKey = { [K in keyof Values]: Values[K] extends boolean ? K : never }[keyof Values];
type SnapshotState = { entries?: ProviderSnapshotEntry[]; status: "loading" | "ready" | "error" };
type PiModesState = { modes?: PiPermissionModes; status: "loading" | "ready" | "error" };
type FieldCtx = { form: FormValues; errors: FormErrors; set<K extends keyof FormValues>(k: K, v: FormValues[K]): void; disabled: boolean; snapshot: SnapshotState; piModes: PiModesState };

const NUMBER_KEYS = Object.keys(NUMBER_LIMITS) as NumberSettingKey[];
const drafts = new Map<string, { base: { values: Values; revision: Ready["revision"] }; form: FormValues }>();
let profileKeySeed = 0;

const stripProfileKeys = (rows: ProfileRow[]): WorkerProfile[] =>
  rows.map(({ name, provider, modeId, thinkingOptionId, description, workingDir }) => ({ name, provider, modeId, thinkingOptionId, description, workingDir }));
const toForm = (values: Values): FormValues => {
  const form = { ...values } as Record<string, unknown>;
  for (const k of NUMBER_KEYS) form[k] = String(values[k]);
  form.workerProfiles = values.workerProfiles.map((p, i) => ({ ...p, key: `saved-${i}` }));
  return form as FormValues;
};
const comparable = (form: FormValues) => JSON.stringify({ ...form, workerProfiles: stripProfileKeys(form.workerProfiles) });
const isAbsolutePath = (p: string) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
const splitProviderModel = (v: string) => { const i = v.indexOf("/"); return i === -1 ? { provider: v.trim(), model: "" } : { provider: v.slice(0, i).trim(), model: v.slice(i + 1).trim() }; };

function parseForm(form: FormValues, t: Translate) {
  const errors: FormErrors = {};
  const profileErrors: ProfileErrors = form.workerProfiles.map(() => ({}));
  const raw = { ...form, workerProfiles: stripProfileKeys(form.workerProfiles) } as Record<string, unknown>;
  for (const k of NUMBER_KEYS) {
    const { min, max } = NUMBER_LIMITS[k], text = form[k].trim();
    const v = /^\d+$/.test(text) ? Number(text) : Number.NaN;
    if (!Number.isInteger(v) || v < min || v > max) errors[k] = t("settings.validation.intRange", { min, max });
    raw[k] = v;
  }
  if (form.workingDir.trim() && !isAbsolutePath(form.workingDir.trim())) errors.workingDir = t("settings.validation.absolutePath");
  if (form.imInboxDir.trim() && !isAbsolutePath(form.imInboxDir.trim())) errors.imInboxDir = t("settings.validation.absolutePathInbox");
  form.workerProfiles.forEach((row, i) => {
    if (row.workingDir.trim() && !isAbsolutePath(row.workingDir.trim())) profileErrors[i] = { ...profileErrors[i], workingDir: t("settings.validation.absolutePathProfile") };
  });
  const parsed = superagentSettings.schema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const k = issue.path[0] as keyof Values | undefined, msg = settingsIssueText(issue, t);
      if (k === "workerProfiles" && typeof issue.path[1] === "number") {
        const row = profileErrors[issue.path[1]], f = issue.path[2] as ProfileField | undefined;
        if (row) row[f ?? "name"] ??= msg;
      } else if (k && !errors[k]) errors[k] = msg;
    }
  }
  const profileErrCount = profileErrors.reduce((n, r) => n + Object.keys(r).length, 0);
  return { values: parsed.success && !Object.keys(errors).length && !profileErrCount ? parsed.data : null, errors, profileErrors, errorCount: Object.keys(errors).length + profileErrCount };
}

export const SuperagentGeneralSettingsScreen = (p: PluginSurfaceProps) => <SettingsScreen {...p} tab="general" />;
export const SuperagentModelSettingsScreen = (p: PluginSurfaceProps) => <SettingsScreen {...p} tab="models" />;
export const SuperagentRuleSettingsScreen = (p: PluginSurfaceProps) => <SettingsScreen {...p} tab="rules" />;
export const SuperagentExecutionSettingsScreen = (p: PluginSurfaceProps) => <SettingsScreen {...p} tab="execution" />;
export const SuperagentImSettingsScreen = (p: PluginSurfaceProps) => <SettingsScreen {...p} tab="im" />;

function SettingsScreen({ tab, theme, host }: PluginSurfaceProps & { tab: SettingsTab }) {
  const settings = useSettings(superagentSettings);
  const t = useT();
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>{t("settings.unavailable.loading")}</Text>;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title={t("settings.unavailable.title")}>
        <SettingsCard>
          <SettingsAction label={t("settings.unavailable.readFailed")} hint={settings.error} actionLabel={t("settings.unavailable.reload")} onPress={() => void settings.reload()} />
          {settings.status === "invalid" ? <SettingsAction label={t("settings.unavailable.restoreLabel")} hint={t("settings.unavailable.restoreHint")} actionLabel={t("settings.unavailable.restoreAction")} onPress={() => void settings.reset()} /> : null}
        </SettingsCard>
      </SettingsSection>
    );
  }
  return <SettingsForm settings={settings} hostId={host.id} theme={theme} tab={tab} />;
}

const EXECUTION_FIELDS: readonly [NumberSettingKey, MessageKey, MessageKey][] = [
  ["workerTimeoutMin", "settings.execution.workerTimeout.label", "settings.execution.workerTimeout.hint"],
  ["routerEvalTimeoutMin", "settings.execution.routerEvalTimeout.label", "settings.execution.routerEvalTimeout.hint"],
  ["threadIdleTimeoutMin", "settings.execution.threadIdleTimeout.label", "settings.execution.threadIdleTimeout.hint"],
  ["workerIdleTimeoutMin", "settings.execution.workerIdleTimeout.label", "settings.execution.workerIdleTimeout.hint"],
  ["maxTicketAttempts", "settings.execution.maxAttempts.label", "settings.execution.maxAttempts.hint"],
  ["evalBatchMs", "settings.execution.evalBatch.label", "settings.execution.evalBatch.hint"],
  ["triggerMaxChars", "settings.execution.triggerMaxChars.label", "settings.execution.triggerMaxChars.hint"],
];

interface ChannelField { name: StringKey; label?: string; labelKey?: MessageKey; hintKey?: MessageKey; placeholder?: string; secret?: boolean; allowlist?: boolean }
interface ChannelSpec { enabled: BooleanKey; titleKey: MessageKey; hintKey: MessageKey; observe?: BooleanKey; allowlistOptional?: boolean; fields: ChannelField[] }

const CHANNELS: ChannelSpec[] = [
  { enabled: "feishuEnabled", titleKey: "settings.channels.feishu.title", hintKey: "settings.channels.feishu.hint", observe: "feishuObserve", fields: [
    { name: "feishuAppId", label: "App ID", placeholder: "cli_..." }, { name: "feishuAppSecret", label: "App Secret", secret: true },
    { name: "feishuAllowUsers", labelKey: "settings.channels.feishu.allowUsers.label", hintKey: "settings.channels.feishu.allowUsers.hint", allowlist: true },
    { name: "feishuAllowChats", labelKey: "settings.channels.feishu.allowChats.label", hintKey: "settings.channels.feishu.allowChats.hint", allowlist: true },
  ] },
  { enabled: "qqEnabled", titleKey: "settings.channels.qq.title", hintKey: "settings.channels.qq.hint", observe: "qqObserve", fields: [
    { name: "qqEndpoint", labelKey: "settings.channels.qq.endpoint.label", placeholder: "ws://127.0.0.1:3001" },
    { name: "qqToken", label: "Access Token", hintKey: "settings.channels.qq.token.hint", secret: true },
    { name: "qqAllowUsers", labelKey: "settings.channels.qq.allowUsers.label", hintKey: "settings.channels.qq.allowUsers.hint", allowlist: true },
    { name: "qqAllowGroups", labelKey: "settings.channels.qq.allowGroups.label", hintKey: "settings.channels.qq.allowGroups.hint", allowlist: true },
  ] },
  { enabled: "dingtalkEnabled", titleKey: "settings.channels.dingtalk.title", hintKey: "settings.channels.dingtalk.hint", fields: [
    { name: "dingtalkClientId", label: "AppKey(ClientId)" }, { name: "dingtalkClientSecret", label: "AppSecret(ClientSecret)", secret: true },
    { name: "dingtalkAllowUsers", labelKey: "settings.channels.dingtalk.allowUsers.label", hintKey: "settings.channels.dingtalk.allowUsers.hint", allowlist: true },
    { name: "dingtalkAllowChats", labelKey: "settings.channels.dingtalk.allowChats.label", hintKey: "settings.channels.dingtalk.allowChats.hint", allowlist: true },
  ] },
  { enabled: "wecomEnabled", titleKey: "settings.channels.wecom.title", hintKey: "settings.channels.wecom.hint", fields: [
    { name: "wecomBotId", label: "Bot ID" }, { name: "wecomSecret", label: "Secret", secret: true },
    { name: "wecomAllowUsers", labelKey: "settings.channels.wecom.allowUsers.label", hintKey: "settings.channels.wecom.allowUsers.hint", allowlist: true },
    { name: "wecomAllowChats", labelKey: "settings.channels.wecom.allowChats.label", hintKey: "settings.channels.wecom.allowChats.hint", allowlist: true },
  ] },
  { enabled: "weixinEnabled", titleKey: "settings.channels.weixin.title", hintKey: "settings.channels.weixin.hint", allowlistOptional: true, fields: [
    { name: "weixinAllowUsers", labelKey: "settings.channels.weixin.allowUsers.label", hintKey: "settings.channels.weixin.allowUsers.hint", allowlist: true },
  ] },
];

function SettingsForm({ settings, hostId, theme, tab }: { settings: Ready; hostId: string; theme: PluginSurfaceProps["theme"]; tab: SettingsTab }) {
  const t = useT();
  const tk = t as unknown as (key: MessageKey) => string;
  let draft = drafts.get(hostId);
  if (!draft) { draft = { base: { values: settings.values, revision: settings.revision }, form: toForm(settings.values) }; drafts.set(hostId, draft); }
  const [, setVer] = useState(0);
  const rerender = useCallback(() => setVer((v) => v + 1), []);
  const [formKey, setFormKey] = useState(0);
  const form = draft.form;
  const dirty = comparable(form) !== comparable(toForm(draft.base.values));
  const { values: parsedValues, errors, profileErrors, errorCount } = useMemo(() => parseForm(form, t), [form, t]);

  useEffect(() => {
    if (settings.revision === draft!.base.revision) return;
    if (comparable(toForm(settings.values)) === comparable(draft!.form)) { draft!.base = { values: settings.values, revision: settings.revision }; rerender(); }
    else if (comparable(draft!.form) === comparable(toForm(draft!.base.values))) {
      draft!.base = { values: settings.values, revision: settings.revision };
      draft!.form = toForm(settings.values);
      setFormKey((k) => k + 1);
      rerender();
    }
  }, [draft, rerender, settings.revision, settings.values]);

  const set = useCallback(<K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    const cur = draft!.form;
    const routerChanged = (key === "routerModel" || key === "inferenceBaseUrl") && String(cur[key]).trim() !== String(value).trim();
    const workerChanged = key === "workerProvider" && splitProviderModel(cur.workerProvider).provider !== splitProviderModel(String(value)).provider;
    draft!.form = { ...cur, [key]: value, ...(routerChanged ? { routerReasoningEffort: "" } : {}), ...(workerChanged ? { workerModeId: "" } : {}) };
    rerender();
  }, [draft, rerender]);

  const setProfile = useCallback((key: string, f: ProfileField, value: string) => {
    draft!.form = {
      ...draft!.form,
      workerProfiles: draft!.form.workerProfiles.map((r) => r.key === key ? {
        ...r, [f]: value, ...(f === "provider" && splitProviderModel(r.provider).provider !== splitProviderModel(value).provider ? { modeId: "" } : {}),
      } : r),
    };
    rerender();
  }, [draft, rerender]);

  const cached = useQueryClient().getQueryData<SuperagentSnapshot>([...STATE_QUERY_KEY, hostId, {}]);
  const serverIssue = cached?.workingDirIssue && cached.workingDir === settings.values.workingDir && form.workingDir === settings.values.workingDir ? t("settings.serverIssue", { issue: cached.workingDirIssue }) : null;
  const providers = useProviderSnapshot(hostId), piQuery = usePiPermissionModes(hostId);
  const snapshot: SnapshotState = providers.isError ? { status: "error" } : providers.data ? { status: "ready", entries: providers.data } : { status: "loading" };
  const piModes: PiModesState = piQuery.isError ? { status: "error" } : piQuery.data ? { status: "ready", modes: piQuery.data } : { status: "loading" };
  const disabled = settings.saving, ctx: FieldCtx = { form, errors, set, disabled, snapshot, piModes };
  const saveLabel = !dirty ? t("settings.status.saved") : errorCount > 0 ? t("settings.status.errors", { count: errorCount }) : t("settings.status.unsaved");
  const removeProfile = (key: string) => { draft!.form = { ...draft!.form, workerProfiles: draft!.form.workerProfiles.filter((r) => r.key !== key) }; rerender(); };
  const addProfile = () => { draft!.form = { ...draft!.form, workerProfiles: [...draft!.form.workerProfiles, { key: `new-${++profileKeySeed}`, name: "", provider: "", modeId: "", thinkingOptionId: "", description: "", workingDir: "" }] }; rerender(); };
  const discard = () => { draft!.base = { values: settings.values, revision: settings.revision }; draft!.form = toForm(settings.values); setFormKey((k) => k + 1); rerender(); };

  return (
    <View key={formKey}>
      {tab === "general" ? (
        <>
          <SettingsSection title={t("settings.workingDir.title")} info={t("settings.workingDir.info")}>
            <SettingsCard>
              <TextField {...ctx} name="workingDir" label={t("settings.workingDir.label")} hint={t("settings.workingDir.hint")} placeholder="/home/me/project" errorOverride={serverIssue} />
              <SettingsSelect label={t("settings.isolation.label")} hint={t(form.workerIsolation === "worktree" ? "settings.isolation.worktreeHint" : "settings.isolation.sharedHint")}
                value={form.workerIsolation} options={[{ label: t("settings.isolation.worktree"), value: "worktree" }, { label: t("settings.isolation.shared"), value: "shared" }]}
                onValueChange={(v) => set("workerIsolation", v)} disabled={disabled} />
              <SwitchField {...ctx} name="workerBackground" label={t("settings.workerBackground.label")} hint={t("settings.workerBackground.hint")} />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={t("settings.delegation.title")} info={t("settings.delegation.info")}>
            <SettingsCard>
              <SwitchField {...ctx} name="agentToolEnabled" label={t("settings.delegation.inject.label")} hint={t("settings.delegation.inject.hint")} />
              {form.agentToolEnabled ? <TextField {...ctx} name="agentToolProviders" label={t("settings.delegation.providers.label")} hint={t("settings.delegation.providers.hint")} placeholder="claude,codex,opencode,omp,copilot" /> : null}
            </SettingsCard>
          </SettingsSection>
        </>
      ) : tab === "models" ? (
        <>
          <SettingsSection title={t("settings.model.title")} info={t("settings.model.info")}>
            <SettingsCard>
              <TextField {...ctx} name="inferenceBaseUrl" label={t("settings.model.inferenceBaseUrl")} hint={t("settings.model.inferenceBaseUrlHint")} placeholder="https://your-inference-host/v1" />
              <TextField {...ctx} name="inferenceApiKey" label={t("settings.model.inferenceApiKey")} hint={t("settings.model.inferenceApiKeyHint")} secret />
              <RouterModelFields {...ctx} theme={theme} />
              <WorkerConfigPickers providerLabel={t(form.workerProfiles.length ? "settings.model.defaultWorker" : "settings.model.worker")}
                providerHint={t(form.workerProfiles.length ? "settings.model.defaultWorkerHint" : "settings.model.workerHint")}
                modeLabel={t("settings.model.workerMode")} thinkingLabel={t("settings.model.defaultWorkerThinking")}
                thinkingFallback={t("settings.model.workerThinkingFallback")} emptyLabel={t("settings.model.auto")}
                provider={form.workerProvider} modeId={form.workerModeId} thinkingOptionId={form.workerThinkingOptionId}
                errors={{ provider: errors.workerProvider, modeId: errors.workerModeId, thinkingOptionId: errors.workerThinkingOptionId }}
                onChange={(f, v) => set(f === "provider" ? "workerProvider" : f === "modeId" ? "workerModeId" : "workerThinkingOptionId", v)}
                disabled={disabled} snapshot={snapshot} piModes={piModes} />
              {form.workerProfiles.length ? <TextField {...ctx} name="workerDescription" label={t("settings.model.workerDescriptionLabel")} hint={t("settings.model.workerDescriptionHint")} placeholder={t("settings.model.workerDescriptionPlaceholder")} /> : null}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={t("settings.profiles.title")} info={t("settings.profiles.info")}>
            {form.workerProfiles.map((row, idx) => {
              const pe = profileErrors[idx] ?? {};
              return (
                <SettingsCard key={row.key}>
                  <SettingsInput label={t("settings.profiles.name")} hint={t("settings.profiles.nameHint", { hint: t(WORKER_PROFILE_NAME_HINT) })} placeholder="code" initialValue={row.name} onChangeText={(v) => setProfile(row.key, "name", v)} disabled={disabled} error={pe.name ?? null} />
                  <WorkerConfigPickers providerLabel="Provider" providerHint={t("settings.profiles.providerHint")} providerPlaceholder="codex/gpt-5.5"
                    modeLabel={t("settings.profiles.mode")} thinkingLabel={t("settings.profiles.thinking")} thinkingFallback={t("settings.profiles.thinkingFallback")}
                    emptyLabel={t("settings.profiles.notSelected")} provider={row.provider} modeId={row.modeId} thinkingOptionId={row.thinkingOptionId}
                    errors={pe} onChange={(f, v) => setProfile(row.key, f, v)} disabled={disabled} snapshot={snapshot} piModes={piModes} />
                  <SettingsInput label={t("settings.profiles.workingDir")} hint={t("settings.profiles.workingDirHint")} placeholder={t("settings.profiles.workingDirPlaceholder")} initialValue={row.workingDir} onChangeText={(v) => setProfile(row.key, "workingDir", v)} disabled={disabled} error={pe.workingDir ?? null} />
                  <SettingsInput label={t("settings.profiles.purpose")} hint={t("settings.profiles.purposeHint")} placeholder={t("settings.profiles.purposePlaceholder")} initialValue={row.description} onChangeText={(v) => setProfile(row.key, "description", v)} disabled={disabled} error={pe.description ?? null} />
                  <SettingsAction label={t("settings.profiles.removeLabel")} hint={t("settings.profiles.removeHint")} actionLabel={t("settings.profiles.removeAction")} disabled={disabled} onPress={() => removeProfile(row.key)} />
                </SettingsCard>
              );
            })}
            <SettingsCard>
              <SettingsAction label={form.workerProfiles.length ? t("settings.profiles.configured", { count: form.workerProfiles.length }) : t("settings.profiles.onlyDefault")}
                hint={form.workerProfiles.length >= MAX_WORKER_PROFILES ? t("settings.profiles.max", { max: MAX_WORKER_PROFILES }) : t("settings.profiles.example")}
                actionLabel={t("settings.profiles.add")} disabled={disabled || form.workerProfiles.length >= MAX_WORKER_PROFILES} onPress={addProfile} />
            </SettingsCard>
          </SettingsSection>
        </>
      ) : tab === "rules" ? (
        <>
          <SettingsSection title={t("settings.routerRules.title")} info={t("settings.routerRules.info")}>
            <SettingsCard>
              <View style={{ padding: space.lg, gap: space.sm }}>
                <Text style={{ color: theme.colors.foreground, fontSize: fontSize.base, lineHeight: 20 }}>{t("settings.routerRules.custom")}</Text>
                <TextInput accessibilityLabel={t("settings.routerRules.accessibility")} multiline textAlignVertical="top" value={form.routerInstructions} onChangeText={(v) => set("routerInstructions", v)}
                  editable={!disabled} placeholder={t("settings.routerRules.placeholder")} placeholderTextColor={theme.colors.foregroundMuted}
                  style={{ minHeight: 180, maxHeight: 420, padding: space.md, borderWidth: 1, borderColor: errors.routerInstructions ? theme.colors.statusDanger : theme.colors.border, borderRadius: radius.md, backgroundColor: theme.colors.surface0, color: theme.colors.foreground, fontSize: fontSize.base, lineHeight: 22, opacity: disabled ? 0.5 : 1 }} />
                <Text style={{ color: errors.routerInstructions ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: fontSize.sm, lineHeight: 18 }}>
                  {errors.routerInstructions ? t("settings.validation.withMax", { error: errors.routerInstructions, max: MAX_ROUTER_INSTRUCTIONS_CHARS }) : t("settings.routerRules.emptyHint")} {form.routerInstructions.length}/{MAX_ROUTER_INSTRUCTIONS_CHARS}
                </Text>
              </View>
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={t("settings.proactive.title")} info={t("settings.proactive.info")}>
            <SettingsCard>
              <SwitchField {...ctx} name="speculativeEnabled" label={t("settings.proactive.speculative.label")} hint={t("settings.proactive.speculative.hint", { max: MAX_SPECULATIVE_TICKETS })} />
              <SwitchField {...ctx} name="watchdogEnabled" label={t("settings.proactive.watchdog.label")} hint={t("settings.proactive.watchdog.hint")} />
              {form.watchdogEnabled ? (
                <>
                  <TextField {...ctx} name="watchdogModel" label={t("settings.proactive.watchdogModel.label")} hint={t("settings.proactive.watchdogModel.hint")} placeholder={t("settings.proactive.watchdogModel.empty")} />
                  <TextField {...ctx} name="watchdogIntervalMin" label={t("settings.proactive.interval.label")} hint={t("settings.proactive.interval.hint")} />
                </>
              ) : null}
            </SettingsCard>
          </SettingsSection>
        </>
      ) : tab === "execution" ? (
        <SettingsSection title={t("settings.execution.title")}>
          <SettingsCard>{EXECUTION_FIELDS.map(([name, lk, hk]) => <TextField key={name} {...ctx} name={name} label={tk(lk)} hint={tk(hk)} />)}</SettingsCard>
        </SettingsSection>
      ) : (
        <SettingsSection title={t("settings.im.title")} info={t("settings.im.info")}>
          {CHANNELS.map((ch) => {
            const enabled = form[ch.enabled], allowlist = ch.fields.filter((f) => f.allowlist);
            const empty = !ch.allowlistOptional && allowlist.every((f) => !parseAllowlist(form[f.name]).length);
            return (
              <SettingsCard key={ch.enabled}>
                <SwitchField {...ctx} name={ch.enabled} label={tk(ch.titleKey)} hint={tk(ch.hintKey)} />
                {enabled && ch.observe ? <SwitchField {...ctx} name={ch.observe} label={t("settings.channels.observe.label")} hint={t("settings.channels.observe.hint")} /> : null}
                {enabled && ch.enabled === "weixinEnabled" ? <WeixinAccountPanel hostId={hostId} theme={theme} savedEnabled={settings.values.weixinEnabled} /> : null}
                {enabled ? ch.fields.map((f) => (
                  <TextField key={f.name} {...ctx} name={f.name} label={f.labelKey ? tk(f.labelKey) : (f.label ?? "")} hint={f.hintKey ? tk(f.hintKey) : undefined}
                    placeholder={f.placeholder} secret={f.secret} errorOverride={empty && f === allowlist[0] ? t("settings.validation.allowlistEmpty") : null} />
                )) : null}
              </SettingsCard>
            );
          })}
          <SettingsCard>
            <TextField {...ctx} name="imReplyMaxChars" label={t("settings.im.replyMaxChars.label")} hint={t("settings.im.replyMaxChars.hint")} />
            <TextField {...ctx} name="imInboxDir" label={t("settings.im.inboxDir.label")} hint={t("settings.im.inboxDir.hint")} placeholder={t("settings.im.inboxDir.placeholder")} />
          </SettingsCard>
        </SettingsSection>
      )}
      <SettingsSection title={t("settings.save.title")}>
        <SettingsCard>
          <SettingsAction label={saveLabel} error={settings.saveError} actionLabel={t(settings.saving ? "settings.save.saving" : "settings.save.action")}
            disabled={!dirty || !parsedValues || settings.saving} onPress={() => { if (parsedValues) void settings.save(parsedValues, draft!.base.revision); }} />
          {dirty || settings.saveError ? (
            <SettingsAction label={t("settings.save.discardLabel")} hint={t(settings.saveError ? "settings.save.discardHintConflict" : "settings.save.discardHint")}
              actionLabel={t("settings.save.discardAction")} disabled={settings.saving} onPress={discard} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

function RouterModelFields({ form, errors, set, disabled, theme }: Pick<FieldCtx, "form" | "errors" | "set" | "disabled"> & { theme: PluginSurfaceProps["theme"] }) {
  const t = useT(), getModels = useRpc(superagentInferenceModelsRpc);
  const [activeField, setActiveField] = useState<"routerModel" | "routerReasoningEffort" | null>(null);
  const [catalog, setCatalog] = useState<{ baseUrl: string; apiKey: string; status: "loading" | "error" | "ready"; models?: InferenceModel[] } | null>(null);
  const [query, setQuery] = useState("");
  const reqId = useRef(0);
  const baseUrl = form.inferenceBaseUrl.trim(), apiKey = form.inferenceApiKey.trim(), modelId = form.routerModel.trim();
  const cur = catalog?.baseUrl === baseUrl && catalog.apiKey === apiKey ? catalog : null;
  const models = cur?.status === "ready" ? cur.models ?? null : null;
  const effort = models?.find((m) => m.id === modelId)?.effort;
  const levels = [...new Set(effort?.supported_levels ?? [])];
  const noEffort = models !== null && !levels.length;
  const effortDefault = effort?.default_level && levels.includes(effort.default_level)
    ? t("settings.model.catalogDefaultLevel", { level: effort.default_level }) : t("settings.model.routerReasoningEffortDefault");
  const openField = cur ? activeField : null;
  const browse = async (name: "routerModel" | "routerReasoningEffort") => {
    setQuery("");
    if (openField === name) { setActiveField(null); return; }
    setActiveField(name);
    if (cur?.status === "ready" || cur?.status === "loading") return;
    const id = ++reqId.current;
    setCatalog({ baseUrl, apiKey, status: "loading" });
    try { const res = await getModels({ baseUrl, apiKey }); if (reqId.current === id) setCatalog({ baseUrl, apiKey, status: "ready", models: res.models }); }
    catch { if (reqId.current === id) setCatalog({ baseUrl, apiKey, status: "error" }); }
  };
  const options = openField === "routerModel" ? models?.map(({ id }) => ({ value: id, label: id }))
    : levels.length ? [{ value: "", label: effortDefault }, ...levels.map((l) => ({ value: l, label: l }))] : undefined;
  const note = cur?.status === "loading" ? t("settings.model.catalogLoading") : cur?.status === "error" ? t("settings.model.catalogFailed") : t("settings.model.catalogEmpty");
  const fields = [
    { name: "routerModel" as const, label: t("settings.model.routerModel"), hint: t("settings.model.routerHint"), placeholder: undefined, width: 240, grow: 2 },
    { name: "routerReasoningEffort" as const, label: t("settings.model.routerReasoningEffort"), hint: modelId && noEffort ? t("settings.model.catalogNoEffort") : t("settings.model.routerReasoningEffortHint"), placeholder: effortDefault, width: 150, grow: 1 },
  ];
  return (
    <View testID="superagent-router-model-fields" style={{ flexDirection: "row", flexWrap: "wrap", gap: space.md, padding: space.lg }}>
      {fields.map(({ name, label, hint, placeholder, width, grow }) => {
        const error = errors[name], canBrowse = Boolean(baseUrl) && (name === "routerModel" || (Boolean(modelId) && !noEffort));
        const matches = options?.filter((o) => o.label.toLowerCase().startsWith(query.trim().toLowerCase()));
        return (
          <View key={name} style={{ flexBasis: width, flexGrow: grow, flexShrink: 1, minWidth: 0, gap: space.xs }}>
            <Text style={{ color: theme.colors.foreground, fontSize: fontSize.base }}>{label}</Text>
            <View style={{ flexDirection: "row", alignItems: "stretch" }}>
              <TextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} value={form[name]}
                onChangeText={(v) => { setActiveField(null); set(name, v); }} editable={!disabled} placeholder={placeholder} placeholderTextColor={theme.colors.foregroundMuted}
                style={{ flex: 1, minWidth: 0, minHeight: 36, paddingHorizontal: space.sm, borderWidth: 1, borderRadius: radius.md, borderColor: error ? theme.colors.statusDanger : theme.colors.border, color: theme.colors.foreground, backgroundColor: theme.colors.surface0, fontSize: fontSize.base, opacity: disabled ? 0.5 : 1 }} />
              {canBrowse ? (
                <Pressable accessibilityLabel={t("settings.model.catalogBrowse", { field: label })} accessibilityRole="button" accessibilityState={{ expanded: openField === name, disabled }} disabled={disabled}
                  onPress={() => void browse(name)} style={{ justifyContent: "center", alignItems: "center", width: 36, marginLeft: space.xs, borderWidth: 1, borderColor: theme.colors.border, borderRadius: radius.md }}>
                  <Icon name={openField === name ? "ChevronUp" : "ChevronDown"} size={16} color={theme.colors.foreground} />
                </Pressable>
              ) : null}
            </View>
            <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: fontSize.sm }}>{error ?? hint}</Text>
            {canBrowse && openField === name ? (
              options?.length ? (
                <View style={{ borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, borderRadius: radius.md }}>
                  <TextInput autoCapitalize="none" autoCorrect={false} accessibilityLabel={t("settings.model.catalogSearch")} placeholder={t("settings.model.catalogSearch")}
                    placeholderTextColor={theme.colors.foregroundMuted} value={query} onChangeText={setQuery}
                    onSubmitEditing={() => { if (matches?.length === 1) { set(name, matches[0].value); setActiveField(null); } }}
                    style={{ minHeight: 36, paddingHorizontal: space.sm, color: theme.colors.foreground, fontSize: fontSize.base, borderBottomWidth: 1, borderColor: theme.colors.border }} />
                  <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ maxHeight: 220 }}>
                    {!matches?.length ? <Text accessibilityLiveRegion="polite" style={{ padding: space.sm, color: theme.colors.foregroundMuted, fontSize: fontSize.sm }}>{t("settings.model.catalogNoMatches")}</Text>
                      : matches.map((o) => (
                        <Pressable key={o.value} accessibilityRole="button" accessibilityState={{ selected: o.value === form[name] }}
                          onPress={() => { set(name, o.value); setActiveField(null); }}
                          style={{ padding: space.sm, backgroundColor: o.value === form[name] ? theme.colors.surface1 : theme.colors.surface0 }}>
                          <Text style={{ color: theme.colors.foreground, fontSize: fontSize.base }}>{o.label}</Text>
                        </Pressable>
                      ))}
                  </ScrollView>
                </View>
              ) : <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, fontSize: fontSize.sm }}>{note}</Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const TextField = ({ form, errors, set, disabled, name, label, hint, placeholder, secret, errorOverride }: FieldCtx & {
  name: StringKey | NumberSettingKey; label: string; hint?: string; placeholder?: string; secret?: boolean; errorOverride?: string | null;
}) => <SettingsInput label={label} hint={hint} placeholder={placeholder} initialValue={form[name]} onChangeText={(v) => set(name, v)} secureTextEntry={secret} disabled={disabled} error={errors[name] ?? errorOverride ?? null} />;

const SwitchField = ({ form, set, disabled, name, label, hint }: FieldCtx & { name: BooleanKey; label: string; hint?: string }) =>
  <SettingsSwitch label={label} hint={hint} value={form[name]} onValueChange={(v) => set(name, v)} disabled={disabled} />;

function providerOptionLabel(e: ProviderSnapshotEntry, t: Translate): string {
  const label = e.label && e.label !== e.provider ? `${e.label}(${e.provider})` : e.provider;
  return e.enabled === false ? t("settings.providerOption.disabled", { label }) : e.status === "loading" ? t("settings.providerOption.loading", { label }) : e.status !== "ready" ? t("settings.providerOption.notReady", { label }) : label;
}

function WorkerConfigPickers({
  providerLabel, providerHint, providerPlaceholder, modeLabel, thinkingLabel, thinkingFallback, emptyLabel,
  provider: value, modeId, thinkingOptionId, errors, onChange, disabled, snapshot, piModes,
}: {
  providerLabel: string; providerHint?: string; providerPlaceholder?: string; modeLabel: string; thinkingLabel: string; thinkingFallback: string; emptyLabel?: string;
  provider: string; modeId: string; thinkingOptionId: string; errors: Partial<Record<"provider" | "modeId" | "thinkingOptionId", string>>;
  onChange(field: "provider" | "modeId" | "thinkingOptionId", value: string): void; disabled: boolean; snapshot: SnapshotState; piModes: PiModesState;
}) {
  const t = useT();
  const { provider, model } = splitProviderModel(value);
  const entry = snapshot.entries?.find((c) => c.provider === provider);
  const models = entry?.models ?? [];
  const isPi = isPiProviderSelection(value);
  const piReady = piModes.status === "ready" ? piModes.modes : undefined;
  const modes = isPi ? (piReady?.available ? piReady.modes : []) : entry?.modes ?? [];
  const selectedMode = modes.find((m) => m.id === modeId);
  const shownMode = isPi && piReady && !piReady.available ? "" : modeId;
  const piDefault = piReady?.modes.find((m) => m.id === piReady.defaultModeId)?.label ?? piReady?.defaultModeId ?? "";
  const modeHint = !provider ? t("settings.modePicker.noProvider")
    : isPi ? (piModes.status === "loading" ? t("settings.modePicker.piLoading") : piModes.status === "error" ? t("settings.modePicker.piError")
      : !piReady?.available ? t("settings.modePicker.piMissing") : shownMode && !selectedMode ? t("settings.modePicker.piSaved", { value: shownMode }) : t("settings.modePicker.piHint", { defaultMode: piDefault }))
    : snapshot.status === "loading" || entry?.status === "loading" ? t("settings.modePicker.loading")
    : snapshot.status === "error" ? t("settings.modePicker.error")
    : modeId && !selectedMode ? t("settings.modePicker.missing")
    : !modes.length ? t("settings.modePicker.none")
    : (selectedMode && "description" in selectedMode ? selectedMode.description : null) ?? t("settings.modePicker.default_hint");
  const reportedThinking = (model ? models.filter((r) => r.id === model) : models).filter((r) => Array.isArray(r.thinkingOptions));
  const enabledProviders = snapshot.entries?.filter((c) => c.enabled !== false) ?? [];
  const defaultModel = models.find((c) => c.isDefault) ?? models[0];
  return (
    <>
      {!snapshot.entries ? (
        <SettingsInput label={providerLabel} hint={providerHint ? t("settings.modelPicker.withHint", { hint: providerHint, state: t(snapshot.status === "loading" ? "settings.modelPicker.loading" : "settings.modelPicker.error") }) : t(snapshot.status === "loading" ? "settings.modelPicker.loading" : "settings.modelPicker.error")}
          placeholder={providerPlaceholder ?? "provider/model"} initialValue={value} onChangeText={(v) => onChange("provider", v)} disabled={disabled} error={errors.provider ?? null} />
      ) : (
        <>
          <SettingsSelect label={providerLabel} hint={providerHint} value={provider} disabled={disabled} error={errors.provider ?? null}
            options={[
              ...(emptyLabel ? [{ label: emptyLabel, value: "" }] : []),
              ...enabledProviders.map((c) => ({ label: providerOptionLabel(c, t), value: c.provider })),
              ...(provider && !enabledProviders.some((c) => c.provider === provider) ? [{ label: entry ? providerOptionLabel(entry, t) : t("settings.modelPicker.notProvided", { provider }), value: provider }] : []),
            ]}
            onValueChange={(next) => { if (next !== provider) onChange("provider", next); }} />
          {provider && models.length > 0 ? (
            <SettingsSelect label="Model" hint={t("settings.modelPicker.modelHint")} value={model} disabled={disabled}
              options={[
                { label: t("settings.modelPicker.defaultModel", { name: defaultModel.label || defaultModel.id }), value: "" },
                ...models.map((c) => ({ label: c.label || c.id, value: c.id })),
                ...(model && !models.some((c) => c.id === model) ? [{ label: t("settings.modelPicker.notInList", { model }), value: model }] : []),
              ]}
              onValueChange={(next) => onChange("provider", next ? `${provider}/${next}` : provider)} />
          ) : provider ? (
            <SettingsInput key={provider} label={t("settings.modelPicker.manual")} hint={t(entry ? "settings.modelPicker.manualNoModels" : "settings.modelPicker.manualNotInList")}
              placeholder={providerPlaceholder ?? "provider/model"} initialValue={value} onChangeText={(v) => onChange("provider", v)} disabled={disabled} />
          ) : null}
        </>
      )}
      <SettingsSelect label={modeLabel} hint={modeHint} value={shownMode} disabled={disabled} error={errors.modeId ?? null}
        options={[
          { label: t("settings.modePicker.default"), value: "" }, ...modes.map((m) => ({ label: m.label || m.id, value: m.id })),
          ...(shownMode && !selectedMode ? [{ label: t("settings.modePicker.saved", { value: shownMode }), value: shownMode }] : []),
        ]}
        onValueChange={(v) => onChange("modeId", v)} />
      {!reportedThinking.length ? (
        <SettingsInput key={value} label={thinkingLabel} hint={t("settings.thinkingPicker.manualHint", { hint: thinkingFallback })} placeholder={t("settings.thinkingPicker.manualPlaceholder")}
          initialValue={thinkingOptionId} onChangeText={(v) => onChange("thinkingOptionId", v)} disabled={disabled} error={errors.thinkingOptionId ?? null} />
      ) : (
        <SettingsSelect label={thinkingLabel} hint={t("settings.thinkingPicker.hint", { hint: thinkingFallback })} value={thinkingOptionId} disabled={disabled} error={errors.thinkingOptionId ?? null}
          options={[
            { label: t("settings.thinkingPicker.default"), value: "" },
            ...reportedThinking.flatMap((r) => (r.thinkingOptions ?? []).map((o) => ({ label: o.label || o.id, value: o.id }))),
            ...(thinkingOptionId && !reportedThinking.some((r) => (r.thinkingOptions ?? []).some((o) => o.id === thinkingOptionId)) ? [{ label: t("settings.thinkingPicker.saved", { value: thinkingOptionId }), value: thinkingOptionId }] : []),
          ]}
          onValueChange={(v) => onChange("thinkingOptionId", v)} />
      )}
    </>
  );
}
