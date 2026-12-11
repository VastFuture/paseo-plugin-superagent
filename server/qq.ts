import { truncate, type TriggerOrigin } from "../shared/model";
import type { ImSource, InboundDrop, InboundMessage } from "./im";
import { t } from "./i18n";

interface QqConfig { endpoint: string; token: string; allowUsers: string[]; allowGroups: string[]; observeGroups: boolean }
interface OneBotEvent { post_type?: string; message_type?: "group" | "private"; group_id?: number; user_id?: number; self_id?: number; message_id?: number; message?: unknown; raw_message?: string }
interface OneBotResponse { echo?: string; data?: { message_id?: number | string } | null; status?: string; retcode?: number }

const RECONNECT_BASE_MS = 2_000, RECONNECT_MAX_MS = 60_000;

function extractText(message: unknown, raw: string, selfId: string): { text: string; addressed: boolean; replyTo: string[] } {
  if (Array.isArray(message)) {
    let addressed = false;
    const parts: string[] = [], replyTo: string[] = [];
    for (const seg of message as { type: string; data: Record<string, unknown> }[]) {
      if (seg?.type === "at") { if (String(seg.data?.qq ?? "") === selfId) addressed = true; }
      else if (seg?.type === "reply" && seg.data?.id !== undefined) replyTo.push(String(seg.data.id));
      else if (seg?.type === "text") parts.push(String(seg.data?.text ?? ""));
    }
    return { text: parts.join(" ").trim(), addressed, replyTo };
  }
  return {
    addressed: new RegExp(`\\[CQ:at[^\\]]*qq=${selfId}[^\\]]*\\]`).test(raw),
    replyTo: [...raw.matchAll(/\[CQ:reply,(?:[^\]]*,)?id=(-?\d+)[^\]]*\]/g)].map((m) => m[1]),
    text: raw.replace(/\[CQ:[^\]]+\]/g, "").trim(),
  };
}

export class QqSource implements ImSource {
  readonly channel = "qq" as const;
  private socket: WebSocket | null = null;
  private stopped = false;
  private reconnectAttempts = 0;
  private echoCounter = 0;
  private readonly pending = new Map<string, { resolve(data?: OneBotResponse["data"]): void; reject(err: Error): void }>();

  constructor(private readonly config: QqConfig) {}

  async start(onTrigger: (m: InboundMessage) => void, onDrop?: (d: InboundDrop) => void): Promise<void> {
    this.stopped = false;
    await this.connect(onTrigger, onDrop);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.socket?.close(1000, "superagent stop");
    this.socket = null;
    this.rejectAll(new Error("QQ source stopped"));
  }

  async send(origin: TriggerOrigin, text: string): Promise<string | null> {
    const isGroup = origin.chatId.startsWith("g:");
    const target = Number(origin.chatId.slice(2));
    const replySeg = origin.messageId && Number.isFinite(Number(origin.messageId)) ? [{ type: "reply", data: { id: Number(origin.messageId) } }] : [];
    const message = [...replySeg, { type: "text", data: { text } }];
    const data = await this.call(isGroup ? "send_group_msg" : "send_private_msg", isGroup ? { group_id: target, message } : { user_id: target, message });
    return data?.message_id != null ? String(data.message_id) : null;
  }

  private connect(onTrigger: (m: InboundMessage) => void, onDrop?: (d: InboundDrop) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.stopped) return reject(new Error("stopped"));
      const socket = new WebSocket(this.config.endpoint, this.config.token ? ["Bearer", this.config.token] : undefined);
      this.socket = socket;
      let opened = false;
      socket.addEventListener("open", () => {
        opened = true;
        this.reconnectAttempts = 0;
        console.log(`[superagent] QQ OneBot connected: ${this.config.endpoint}`);
        resolve();
      });
      socket.addEventListener("message", (event) => {
        let frame: OneBotEvent & OneBotResponse;
        try { frame = JSON.parse(String(event.data)); } catch { return; }
        if (frame.echo !== undefined) {
          const w = this.pending.get(frame.echo);
          if (w) {
            this.pending.delete(frame.echo);
            if (frame.status === "ok" || frame.retcode === 0) w.resolve(frame.data);
            else w.reject(new Error(`OneBot ${frame.echo} failed: ${frame.status ?? frame.retcode}`));
          }
          return;
        }
        if (frame.post_type === "message") {
          const inbound = this.translate(frame, onDrop);
          if (inbound) onTrigger(inbound);
        }
      });
      socket.addEventListener("close", () => {
        this.rejectAll(new Error("QQ OneBot connection closed"));
        if (this.stopped) return;
        const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.reconnectAttempts++, RECONNECT_MAX_MS);
        console.warn(`[superagent] QQ OneBot closed; reconnect in ${delay}ms`);
        setTimeout(() => {
          if (!this.stopped) this.connect(onTrigger, onDrop).catch((e) => console.error("[superagent] QQ OneBot reconnect failed", e));
        }, delay);
        if (!opened) reject(new Error(`QQ OneBot connect failed: ${this.config.endpoint}`));
      });
      socket.addEventListener("error", () => {});
    });
  }

  private translate(event: OneBotEvent, onDrop?: (drop: InboundDrop) => void): InboundMessage | null {
    const userId = event.user_id !== undefined ? String(event.user_id) : "";
    if (!userId || !this.config.allowUsers.includes(userId)) return null;
    const selfId = event.self_id !== undefined ? String(event.self_id) : "";
    const { text, addressed, replyTo } = extractText(event.message, event.raw_message ?? "", selfId);
    const messageId = event.message_id !== undefined ? String(event.message_id) : null;
    const sender = `qq:${userId}`;
    if (event.message_type === "group") {
      const groupId = event.group_id !== undefined ? String(event.group_id) : "";
      if (!groupId || !this.config.allowGroups.includes(groupId)) return null;
      const base = {
        origin: { channel: "qq" as const, accountId: selfId || undefined, chatId: `g:${groupId}`, messageId, senderId: userId, senderName: null },
        threadKey: `qq:group:${groupId}`, title: t("server.title.qqGroup", { text: truncate(text, 40) }), text, sender, replyTo,
      };
      if (!addressed) {
        if (this.config.observeGroups) return text ? { ...base, context: true } : null;
        onDrop?.({ ...base, reason: t("server.filter.notMentioned") });
        return null;
      }
      return text ? base : null;
    }
    if (event.message_type === "private" && text) {
      return {
        origin: { channel: "qq", accountId: selfId || undefined, chatId: `u:${userId}`, messageId, senderId: userId, senderName: null },
        threadKey: `qq:friend:${userId}`, title: t("server.title.qqDirect", { text: truncate(text, 40) }), text, sender, replyTo,
      };
    }
    return null;
  }

  private call(action: string, params: Record<string, unknown>): Promise<OneBotResponse["data"]> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("QQ OneBot socket is not connected"));
    const echo = `sa-${++this.echoCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(echo); reject(new Error(`OneBot ${action} timed out`)); }, 30_000);
      this.pending.set(echo, { resolve: (d) => { clearTimeout(timer); resolve(d); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.socket!.send(JSON.stringify({ action, params, echo }));
    });
  }

  private rejectAll(error: Error): void {
    for (const w of this.pending.values()) w.reject(error);
    this.pending.clear();
  }
}
