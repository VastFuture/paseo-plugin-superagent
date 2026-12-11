import { randomUUID } from "node:crypto";
import { truncate, type TriggerOrigin } from "../shared/model";
import { SeenSet, sleepAbortable, type DropHandler, type ImSource, type InboundMessage, type TriggerHandler } from "./im";
import {
  baseInfo, isAbortError, weixinPost, WEIXIN_STALE_TOKEN_ERRCODE, WeixinItemType, WeixinMessageState, WeixinMessageType,
  type GetUpdatesResponse, type SendMessageResponse, type WeixinMessage, type WeixinMessageItem,
} from "./weixin-api";
import { describePendingAttachment, describeSavedAttachment, joinLines, saveAttachments } from "./im-attachments";
import { weixinMediaRefs, weixinPendingAttachment } from "./weixin-media";
import { loadWeixinCursor, saveWeixinCursor, type WeixinAccount } from "./weixin-store";
import { t } from "./i18n";

interface WeixinConfig { account: WeixinAccount; allowUsers: string[]; inboxDir?: () => string }
export interface WeixinSourceStatus {
  state: "starting" | "polling" | "retrying" | "paused" | "stopped";
  lastError: string | null; lastPollAt: string | null; lastInboundAt: string | null; pausedUntil: string | null;
}

const DEFAULT_LONG_POLL_MS = 35_000, LONG_POLL_MARGIN_MS = 5_000, SEND_TIMEOUT_MS = 15_000, NOTIFY_TIMEOUT_MS = 3_000;
const RETRY_DELAY_MS = 2_000, BACKOFF_DELAY_MS = 30_000, MAX_FAILURES = 3, STALE_PAUSE_MS = 60 * 60_000;

const businessError = (r: { ret?: number; errcode?: number }): number | null =>
  typeof r.ret === "number" && r.ret !== 0 ? r.ret : typeof r.errcode === "number" && r.errcode !== 0 ? r.errcode : null;

export function extractWeixinText(items: WeixinMessageItem[] = []): { text: string; replyTo: string[] } {
  const parts: string[] = [], replyTo: string[] = [];
  for (const item of items) {
    if (item.type === WeixinItemType.TEXT && item.text_item?.text) parts.push(item.text_item.text);
    else if (item.type === WeixinItemType.VOICE && item.voice_item?.text) parts.push(item.voice_item.text);
    const refId = item.ref_msg?.svr_id?.trim() || item.ref_msg?.message_item?.msg_id?.trim();
    if (refId && !replyTo.includes(refId)) replyTo.push(refId);
  }
  return { text: parts.join("\n").trim(), replyTo };
}

export class WeixinSource implements ImSource {
  readonly channel = "weixin" as const;
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private seen = new SeenSet();
  private contextTokens = new Map<string, string>();
  private current: WeixinSourceStatus = { state: "stopped", lastError: null, lastPollAt: null, lastInboundAt: null, pausedUntil: null };

  constructor(private readonly config: WeixinConfig) {}
  status(): WeixinSourceStatus { return { ...this.current }; }

  async start(onTrigger: TriggerHandler, onDrop?: DropHandler): Promise<void> {
    const abort = (this.abort = new AbortController());
    this.current = { ...this.current, state: "starting", lastError: null, pausedUntil: null };
    void this.notify("ilink/bot/msg/notifystart");
    this.loop = this.run(abort.signal, onTrigger, onDrop).catch((error) => {
      console.error("[superagent] weixin poll loop crashed", error);
      this.current = { ...this.current, state: "stopped", lastError: t("server.weixin.pollCrashed") };
    });
  }

  async stop(): Promise<void> {
    if (!this.abort) return;
    this.abort.abort();
    this.abort = null;
    await this.loop;
    this.loop = null;
    this.current = { ...this.current, state: "stopped" };
    await this.notify("ilink/bot/msg/notifystop");
  }

  async send(origin: TriggerOrigin, text: string): Promise<string | null> {
    const { account } = this.config;
    const res = await weixinPost<SendMessageResponse>(account.baseUrl, "ilink/bot/sendmessage", {
      msg: {
        from_user_id: "", to_user_id: origin.chatId, client_id: `superagent-${randomUUID()}`,
        message_type: WeixinMessageType.BOT, message_state: WeixinMessageState.FINISH,
        context_token: this.contextTokens.get(origin.chatId) ?? origin.replyRef ?? undefined,
        item_list: [{ type: WeixinItemType.TEXT, text_item: { text } }],
      },
      base_info: baseInfo(),
    }, { token: account.token, timeoutMs: SEND_TIMEOUT_MS });
    const code = businessError(res);
    if (code !== null) throw new Error(`weixin send rejected (${code})`);
    return res.message_id != null ? String(res.message_id) : null;
  }

  private async notify(endpoint: string): Promise<void> {
    const { account } = this.config;
    try {
      const code = businessError(await weixinPost<{ ret?: number; errcode?: number }>(account.baseUrl, endpoint, { base_info: baseInfo() }, { token: account.token, timeoutMs: NOTIFY_TIMEOUT_MS }));
      if (code !== null) console.warn(`[superagent] weixin ${endpoint} returned ${code}`);
    } catch (error) { console.warn(`[superagent] weixin ${endpoint} failed: ${error instanceof Error ? error.message : String(error)}`); }
  }

  private async run(signal: AbortSignal, onTrigger: TriggerHandler, onDrop?: DropHandler): Promise<void> {
    const { account } = this.config;
    let cursor = await loadWeixinCursor(account.botId).catch(() => "");
    let longPollMs = DEFAULT_LONG_POLL_MS, failures = 0;
    const fail = async (message: string) => {
      failures++;
      this.current = { ...this.current, state: "retrying", lastError: message };
      console.warn(`[superagent] weixin getupdates: ${message} (${failures}/${MAX_FAILURES})`);
      const backoff = failures >= MAX_FAILURES;
      if (backoff) failures = 0;
      await sleepAbortable(backoff ? BACKOFF_DELAY_MS : RETRY_DELAY_MS, signal);
    };
    while (!signal.aborted) {
      let res: GetUpdatesResponse;
      try {
        res = await weixinPost<GetUpdatesResponse>(account.baseUrl, "ilink/bot/getupdates", { get_updates_buf: cursor, base_info: baseInfo() }, { token: account.token, timeoutMs: longPollMs + LONG_POLL_MARGIN_MS, signal });
      } catch (error) {
        if (signal.aborted) break;
        if (isAbortError(error)) continue;
        await fail(error instanceof Error ? error.message : String(error));
        continue;
      }
      if (typeof res.longpolling_timeout_ms === "number" && res.longpolling_timeout_ms > 0) longPollMs = res.longpolling_timeout_ms;
      const code = businessError(res);
      if (code === WEIXIN_STALE_TOKEN_ERRCODE) {
        failures = 0;
        this.current = { ...this.current, state: "paused", pausedUntil: new Date(Date.now() + STALE_PAUSE_MS).toISOString(), lastError: t("server.weixin.sessionExpired") };
        console.warn("[superagent] weixin bot token is stale; pausing for 1 hour");
        await sleepAbortable(STALE_PAUSE_MS, signal);
        continue;
      }
      if (code !== null) { await fail(t("server.weixin.getUpdatesFailed", { code, detail: res.errmsg ? ` ${res.errmsg}` : "" })); continue; }
      failures = 0;
      const now = new Date().toISOString();
      this.current = { ...this.current, state: "polling", lastError: null, pausedUntil: null, lastPollAt: now };
      for (const message of res.msgs ?? []) {
        if (signal.aborted) return;
        try {
          const inbound = await this.translate(message, onDrop, signal);
          if (inbound) { this.current = { ...this.current, lastInboundAt: now }; onTrigger(inbound); }
        } catch (error) { console.error("[superagent] weixin inbound message handling failed", error); }
      }
      if (res.get_updates_buf) {
        cursor = res.get_updates_buf;
        await saveWeixinCursor(account.botId, cursor).catch((e) => console.error("[superagent] weixin cursor persist failed", e));
      }
    }
  }

  async translate(message: WeixinMessage, onDrop?: DropHandler, signal?: AbortSignal): Promise<InboundMessage | null> {
    if (message.message_type !== WeixinMessageType.USER) return null;
    const from = message.from_user_id?.trim();
    if (!from) return null;
    const messageId = message.message_id?.trim() || message.item_list?.map((i) => i.msg_id?.trim()).find(Boolean) || null;
    if ((messageId && this.seen.check(messageId)) || !this.config.allowUsers.includes(from)) return null;
    const { text, replyTo } = extractWeixinText(message.item_list);
    const media = weixinMediaRefs(message.item_list);
    const sender = `weixin:${from}`, groupId = message.group_id?.trim();
    if (groupId) {
      const summary = joinLines([text, ...media.map((r) => describePendingAttachment("weixin", r))]);
      if (summary) {
        onDrop?.({
          origin: { channel: "weixin", accountId: this.config.account.botId, chatId: groupId, messageId, senderId: from, senderName: null },
          threadKey: `weixin:group:${groupId}`, title: t("server.title.weixinGroup", { text: truncate(summary, 40) }),
          text: summary, sender, reason: t("server.filter.weixinGroupUnsupported"), replyTo,
        });
      }
      return null;
    }
    if (message.context_token) this.contextTokens.set(from, message.context_token);
    if (!text && !media.length) {
      console.log(`[superagent] weixin message ${messageId ?? "?"} ignored: no text or attachment (item types: ${(message.item_list ?? []).map((i) => i.type ?? "?").join(",") || "none"})`);
      return null;
    }
    const attachments = media.length ? await saveAttachments("weixin", messageId, media.map(weixinPendingAttachment), { signal, inboxDir: this.config.inboxDir?.() }) : [];
    const body = joinLines([text, ...attachments.map((a) => describeSavedAttachment("weixin", a))]);
    const headline = text || media.map((r) => describePendingAttachment("weixin", r)).join(" ");
    return {
      origin: { channel: "weixin", accountId: this.config.account.botId, chatId: from, messageId, replyRef: message.context_token ?? null, senderId: from, senderName: null },
      threadKey: `weixin:user:${from}`, title: t("server.title.weixinDirect", { text: truncate(headline, 40) }), text: body, sender, replyTo,
    };
  }
}
