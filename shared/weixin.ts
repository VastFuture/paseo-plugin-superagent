import { z } from "zod";

export const WEIXIN_LOGIN_PHASES = ["idle", "starting", "waiting", "scanned", "need_verify", "verifying", "confirmed", "failed"] as const;

export const WeixinLoginSnapshotSchema = z.object({
  phase: z.enum(WEIXIN_LOGIN_PHASES),
  qrUrl: z.string().nullable(),
  qrModules: z.array(z.string()).nullable(),
  message: z.string().nullable(),
});
export type WeixinLoginSnapshot = z.infer<typeof WeixinLoginSnapshotSchema>;

export const WeixinStatusSchema = z.object({
  account: z.object({ botId: z.string(), userId: z.string().nullable(), savedAt: z.string() }).nullable(),
  login: WeixinLoginSnapshotSchema,
  source: z.object({
    state: z.enum(["starting", "polling", "retrying", "paused", "stopped"]),
    lastError: z.string().nullable(),
    lastPollAt: z.string().nullable(),
    lastInboundAt: z.string().nullable(),
    pausedUntil: z.string().nullable(),
  }).nullable(),
});
export type WeixinStatus = z.infer<typeof WeixinStatusSchema>;

export const weixinLoginActive = (phase: WeixinLoginSnapshot["phase"]): boolean =>
  phase !== "idle" && phase !== "confirmed" && phase !== "failed";
