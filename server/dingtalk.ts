import { DWClient, TOPIC_ROBOT, type DWClientDownStream } from "dingtalk-stream";
import { truncate, type TriggerOrigin } from "../shared/model";
import { abortableTimeout, SeenSet, type ImSource, type InboundMessage } from "./im";
import {
  channelLabel, describePendingAttachment, describeSavedAttachment, downloadBuffer, fileNameFromDisposition,
  InboundQueue, joinLines, saveAttachments, type AttachmentKind, type PendingAttachment,
} from "./im-attachments";
import { t } from "./i18n";

interface DingtalkConfig { clientId: string; clientSecret: string; allowUsers: string[]; allowChats: string[]; inboxDir?: () => string }
export interface DingtalkRobotMessage {
  msgId: string; msgtype: string; conversationId: string; conversationType?: string;
  senderStaffId?: string; senderNick?: string; sessionWebhook?: string; robotCode?: string;
  text?: { content?: string }; content?: unknown;
}
export interface DingtalkResource { kind: AttachmentKind; downloadCode: string; fileName?: string }
export interface DingtalkContent { text: string; resources: DingtalkResource[]; note?: string }

const API_BASE = "https://api.dingtalk.com";
const str = (v: unknown) => (typeof v === "string" ? v : "");

function contentObject(content: unknown): Record<string, unknown> {
  let v = content;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return {}; } }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function parseDingtalkMessage(message: DingtalkRobotMessage): DingtalkContent {
  const c = contentObject(message.content);
  const code = (...keys: string[]) => keys.map((k) => str(c[k])).find(Boolean) ?? "";
  switch (message.msgtype) {
    case "text": return { text: message.text?.content ?? "", resources: [] };
    case "richText": {
      let els: unknown = c.richText;
      if (typeof els === "string") { try { els = JSON.parse(els); } catch { els = []; } }
      const parts: string[] = [], resources: DingtalkResource[] = [];
      for (const el of Array.isArray(els) ? (els as Record<string, unknown>[]) : []) {
        const type = str(el?.type);
        if ((!type || type === "text") && typeof el.text === "string") parts.push(el.text);
        else if (type === "picture") { const dc = str(el.downloadCode) || str(el.pictureDownloadCode); if (dc) resources.push({ kind: "image", downloadCode: dc }); }
      }
      return { text: parts.join(""), resources };
    }
    case "picture": { const dc = code("downloadCode", "pictureDownloadCode"); return { text: "", resources: dc ? [{ kind: "image", downloadCode: dc }] : [] }; }
    case "file": {
      const dc = code("downloadCode"), fileName = str(c.fileName) || undefined;
      return { text: "", resources: dc ? [{ kind: "file", downloadCode: dc, fileName }] : [], note: dc ? undefined : t("server.note.dingtalkNoDownloadCode", { name: fileName ? ` ${fileName}` : "" }) };
    }
    case "video": { const dc = code("downloadCode", "videoDownloadCode"); return { text: "", resources: dc ? [{ kind: "video", downloadCode: dc }] : [] }; }
    case "audio": {
      const rec = str(c.recognition).trim();
      if (rec) return { text: rec, resources: [] };
      const dc = code("downloadCode");
      return { text: "", resources: dc ? [{ kind: "audio", downloadCode: dc }] : [] };
    }
    default: return { text: "", resources: [], note: t("server.note.unsupported", { channel: channelLabel("dingtalk"), type: message.msgtype }) };
  }
}

export class DingtalkSource implements ImSource {
  readonly channel = "dingtalk" as const;
  private client: DWClient | null = null;
  private stopped = false;
  private seen = new SeenSet();
  private inbound = new InboundQueue("dingtalk");
  private abort: AbortController | null = null;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: DingtalkConfig) {}

  async start(onTrigger: (message: InboundMessage) => void): Promise<void> {
    this.stopped = false;
    const abort = (this.abort = new AbortController());
    const client = new DWClient({ clientId: this.config.clientId, clientSecret: this.config.clientSecret, debug: false, keepAlive: true });
    client.registerCallbackListener(TOPIC_ROBOT, (ds: DWClientDownStream) => {
      if (ds.headers?.messageId) this.client?.socketCallBackResponse(ds.headers.messageId, {});
      void this.inbound.push(async () => { const msg = await this.translate(ds, abort.signal); if (msg) onTrigger(msg); });
    });
    this.client = client;
    await client.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort?.abort();
    this.abort = null;
    try { this.client?.disconnect(); } catch (error) { console.error("[superagent] dingtalk disconnect failed", error); }
    this.client = null;
  }

  async send(origin: TriggerOrigin, text: string): Promise<null> {
    if (!origin.replyRef) throw new Error("dingtalk reply missing sessionWebhook");
    const { signal, cleanup } = abortableTimeout(30_000);
    try {
      const res = await fetch(origin.replyRef, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ msgtype: "text", text: { content: text } }), signal });
      if (!res.ok) throw new Error(`dingtalk webhook reply failed: HTTP ${res.status}`);
      const result = (await res.json()) as { errcode?: number };
      if (result.errcode !== 0) throw new Error(`dingtalk reply rejected (${result.errcode})`);
    } finally { cleanup(); }
    return null;
  }

  private async postJson<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
    const { signal, cleanup } = abortableTimeout(15_000);
    try {
      const res = await fetch(`${API_BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal });
      if (!res.ok) throw new Error(t("server.dingtalk.httpError", { path, status: res.status }));
      return (await res.json()) as T;
    } catch (error) {
      if (signal.aborted) throw new Error(t("server.dingtalk.timeout", { path }));
      throw error;
    } finally { cleanup(); }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    const res = await this.postJson<{ accessToken?: string; expireIn?: number }>("/v1.0/oauth2/accessToken", { appKey: this.config.clientId, appSecret: this.config.clientSecret });
    if (!res.accessToken) throw new Error(t("server.dingtalk.noAccessToken"));
    this.token = { value: res.accessToken, expiresAt: Date.now() + Math.max((res.expireIn ?? 7200) * 1000 - 5 * 60_000, 60_000) };
    return res.accessToken;
  }

  private pending(r: DingtalkResource, robotCode: string): PendingAttachment {
    return {
      kind: r.kind, fileName: r.fileName, quoted: false,
      download: async (signal) => {
        const token = await this.accessToken();
        const { downloadUrl } = await this.postJson<{ downloadUrl?: string }>("/v1.0/robot/messageFiles/download", { downloadCode: r.downloadCode, robotCode }, { "x-acs-dingtalk-access-token": token });
        if (!downloadUrl) throw new Error(t("server.dingtalk.noDownloadUrl"));
        const { data, headers } = await downloadBuffer(downloadUrl, { signal });
        return { data, fileName: fileNameFromDisposition(headers?.get("content-disposition")) };
      },
    };
  }

  async translate(downstream: DWClientDownStream, signal?: AbortSignal): Promise<InboundMessage | null> {
    if (this.stopped) return null;
    let m: DingtalkRobotMessage;
    try { m = JSON.parse(downstream.data) as DingtalkRobotMessage; } catch { return null; }
    if (!m.conversationId || !m.senderStaffId || !m.msgId || this.seen.check(m.msgId)) return null;
    if (!this.config.allowUsers.includes(m.senderStaffId) && !this.config.allowChats.includes(m.conversationId)) return null;
    const parsed = parseDingtalkMessage(m);
    const text = parsed.text.replace(/^@\S+\s?/, "").trim();
    const robotCode = m.robotCode || this.config.clientId;
    const saved = parsed.resources.length
      ? await saveAttachments("dingtalk", m.msgId, parsed.resources.map((r) => this.pending(r, robotCode)), { signal, inboxDir: this.config.inboxDir?.() })
      : [];
    const body = joinLines([text, parsed.note, ...saved.map((a) => describeSavedAttachment("dingtalk", a))]);
    if (!body) return null;
    const headline = text || parsed.note || parsed.resources.map((r) => describePendingAttachment("dingtalk", r)).join(" ");
    return {
      origin: { channel: "dingtalk", accountId: this.config.clientId, chatId: m.conversationId, messageId: m.msgId, replyRef: m.sessionWebhook ?? null, senderId: m.senderStaffId, senderName: m.senderNick ?? null },
      threadKey: `dingtalk:conv:${m.conversationId}`,
      title: t(m.conversationType === "2" ? "server.title.dingtalkGroup" : "server.title.dingtalkDirect", { text: truncate(headline, 40) }),
      text: body, sender: `dingtalk:${m.senderStaffId}`,
    };
  }
}
