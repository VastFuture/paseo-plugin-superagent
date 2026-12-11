import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import type { MessageKey, Translate } from "./i18n";

export const NUMBER_LIMITS = {
  evalBatchMs: { min: 0, max: 60000 },
  workerTimeoutMin: { min: 5, max: 1440 },
  routerEvalTimeoutMin: { min: 1, max: 60 },
  threadIdleTimeoutMin: { min: 5, max: 43200 },
  workerIdleTimeoutMin: { min: 1, max: 43200 },
  maxTicketAttempts: { min: 0, max: 5 },
  triggerMaxChars: { min: 500, max: 64000 },
  imReplyMaxChars: { min: 100, max: 4000 },
  watchdogIntervalMin: { min: 5, max: 240 },
} as const;
export type NumberSettingKey = keyof typeof NUMBER_LIMITS;

const boundedInt = (key: NumberSettingKey, fallback: number) =>
  z.number().int().min(NUMBER_LIMITS[key].min).max(NUMBER_LIMITS[key].max).default(fallback);
const text = (max: number) => z.string().trim().max(max).default("");

export const DEFAULT_WORKER_PROFILE = "default";
export const MAX_WORKER_PROFILES = 8;
export const MAX_ROUTER_INSTRUCTIONS_CHARS = 12000;
export const WORKER_PROFILE_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,23}$/;
export const WORKER_PROFILE_NAME_HINT = "validation.profileNameFormat" satisfies MessageKey;
export const DEFAULT_WORKSPACE_TITLE = "labels.workspace.default" satisfies MessageKey;
export const THINKING_OPTION_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;

const ThinkingOptionSchema = z.string().trim().max(64)
  .regex(new RegExp(`^(?:${THINKING_OPTION_PATTERN.source})?$`), "validation.thinkingOption" satisfies MessageKey)
  .default("");

export const WorkerProfileSchema = z.object({
  name: z.string().trim().regex(WORKER_PROFILE_NAME_PATTERN, WORKER_PROFILE_NAME_HINT)
    .refine((n) => n !== DEFAULT_WORKER_PROFILE, { message: "validation.reservedProfileName" satisfies MessageKey, params: { name: DEFAULT_WORKER_PROFILE } }),
  provider: z.string().trim().min(1, "validation.providerRequired" satisfies MessageKey).max(120),
  modeId: text(500),
  thinkingOptionId: ThinkingOptionSchema,
  description: z.string().trim().min(1, "validation.descriptionRequired" satisfies MessageKey).max(300),
  workingDir: text(1024),
});
export type WorkerProfile = z.infer<typeof WorkerProfileSchema>;

const WorkerProfilesSchema = z.array(WorkerProfileSchema).max(MAX_WORKER_PROFILES).superRefine((profiles, ctx) => {
  const seen = new Set<string>();
  profiles.forEach((p, i) => {
    if (seen.has(p.name)) {
      ctx.addIssue({ code: "custom", path: [i, "name"], message: "validation.duplicateProfileName" satisfies MessageKey, params: { name: p.name } });
    }
    seen.add(p.name);
  });
}).default([]);

export const superagentSettings = defineSettings({
  id: "superagent",
  scope: "host",
  version: 18,
  schema: z.object({
    inferenceBaseUrl: text(1000),
    inferenceApiKey: text(8192),
    routerModel: text(200),
    routerReasoningEffort: text(120),
    routerInstructions: text(MAX_ROUTER_INSTRUCTIONS_CHARS),
    workerProvider: text(120),
    workerModeId: text(500),
    workerThinkingOptionId: ThinkingOptionSchema,
    workerDescription: text(300),
    workerProfiles: WorkerProfilesSchema,
    workingDir: text(1024),
    workerIsolation: z.enum(["worktree", "shared"]).default("worktree"),
    workerBackground: z.boolean().default(false),
    evalBatchMs: boundedInt("evalBatchMs", 1500),
    workerTimeoutMin: boundedInt("workerTimeoutMin", 120),
    routerEvalTimeoutMin: boundedInt("routerEvalTimeoutMin", 10),
    threadIdleTimeoutMin: boundedInt("threadIdleTimeoutMin", 1440),
    workerIdleTimeoutMin: boundedInt("workerIdleTimeoutMin", 1440),
    maxTicketAttempts: boundedInt("maxTicketAttempts", 1),
    triggerMaxChars: boundedInt("triggerMaxChars", 8000),
    agentToolEnabled: z.boolean().default(true),
    agentToolProviders: text(500),
    feishuEnabled: z.boolean().default(false),
    feishuAppId: text(120),
    feishuAppSecret: text(200),
    feishuAllowUsers: text(2000),
    feishuAllowChats: text(2000),
    feishuObserve: z.boolean().default(false),
    qqEnabled: z.boolean().default(false),
    qqEndpoint: text(300),
    qqToken: text(200),
    qqAllowUsers: text(2000),
    qqAllowGroups: text(2000),
    qqObserve: z.boolean().default(false),
    dingtalkEnabled: z.boolean().default(false),
    dingtalkClientId: text(120),
    dingtalkClientSecret: text(200),
    dingtalkAllowUsers: text(2000),
    dingtalkAllowChats: text(2000),
    wecomEnabled: z.boolean().default(false),
    wecomBotId: text(120),
    wecomSecret: text(200),
    wecomAllowUsers: text(2000),
    wecomAllowChats: text(2000),
    weixinEnabled: z.boolean().default(false),
    weixinAllowUsers: text(2000),
    imReplyMaxChars: boundedInt("imReplyMaxChars", 600),
    imInboxDir: text(1024),
    speculativeEnabled: z.boolean().default(false),
    watchdogEnabled: z.boolean().default(false),
    watchdogModel: text(200),
    watchdogIntervalMin: boundedInt("watchdogIntervalMin", 30),
  }),
  migrate: (values) => values,
});

export type SuperagentSettingsValues = z.infer<typeof superagentSettings.schema>;
export const SETTINGS_DEFAULTS: SuperagentSettingsValues = superagentSettings.schema.parse({});

export function parseAllowlist(input: string): string[] {
  return input.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
}

const VALIDATION_KEYS = new Set<string>([
  "validation.profileNameFormat", "validation.thinkingOption", "validation.reservedProfileName",
  "validation.providerRequired", "validation.descriptionRequired", "validation.duplicateProfileName",
] satisfies MessageKey[]);

export function settingsIssueText(issue: { code: string; message: string; params?: Record<string, unknown> }, t: Translate): string {
  if (issue.code === "too_big") return t("validation.tooLong");
  if (!VALIDATION_KEYS.has(issue.message)) return issue.message;
  const name = typeof issue.params?.name === "string" ? issue.params.name : "";
  return (t as (key: string, vars?: Record<string, string>) => string)(issue.message, { name });
}
