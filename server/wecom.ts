import { WSClient, type BaseMessage, type ImageContent, type QuoteContent, type WsFrame } from "@wecom/aibot-node-sdk";
import { createDecipheriv } from "node:crypto";
import { truncate, type TriggerOrigin } from "../shared/model";
import { SeenSet, type ImSource, type InboundMessage } from "./im";
import {
  channelLabel, describePendingAttachment, describeSavedAttachment, downloadBuffer, fileNameFromDisposition,
  IM_ATTACHMENT_MAX_BYTES, InboundQueue, joinLines, saveAttachments, type AttachmentKind, type PendingAttachment,
} from "./im-attachments";
import { t } from "./i18n";
import { readWecomRequestAction, wecomRequestCard } from "./im-cards";
import type { ImRequestCard } from "./im-requests";

interface WecomConfig { botId: string; secret: string; allowUsers: string[]; allowChats: string[]; inboxDir?: () => string }
export interface WecomResource { kind: AttachmentKind; url: string; aesKey?: string }
export interface WecomContent { text: string; resources: WecomResource[]; note?: string }

const resource = (kind: AttachmentKind, media: ImageContent | undefined): WecomResource[] =>
  media?.url ? [{ kind, url: media.url, aesKey: media.aeskey || undefined }] : [];

export function parseWecomContent(message: Pick<BaseMessage, "msgtype"> & Record<string, any>): WecomContent {
  switch (message.msgtype) {
    case "text": return { text: message.text?.content ?? "", resources: [] };
    case "voice": return { text: message.voice?.content ?? "", resources: [] };
    case "image": return { text: "", resources: resource("image", message.image) };
    case "file": return { text: "", resources: resource("file", message.file) };
    case "video": return { text: "", resources: resource("video", message.video) };
    case "mixed": {
      const parts: string[] = [], resources: WecomResource[] = [];
      for (const item of message.mixed?.msg_item ?? []) {
        if (item?.msgtype === "text" && item.text?.content) parts.push(item.text.content);
        else if (item?.msgtype === "image") resources.push(...resource("image", item.image));
      }
      return { text: parts.join("\n"), resources };
    }
    default: return { text: "", resources: [], note: t("server.note.unsupported", { channel: channelLabel("wecom"), type: message.msgtype }) };
  }
}

export function decryptWecomFile(encrypted: Buffer, aesKey: string): Buffer {
  const key = Buffer.from(aesKey, "base64");
  if (key.length !== 32) throw new Error(t("server.crypto.badKeyLength", { length: key.length }));
  const decipher = createDecipheriv("aes-256-cbc", key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  const pad = decrypted[decrypted.length - 1] ?? 0;
  if (pad < 1 || pad > 32 || pad > decrypted.length || !decrypted.subarray(decrypted.length - pad).every((b) => b === pad)) {
    throw new Error(t("server.crypto.badPadding"));
  }
  return decrypted.subarray(0, decrypted.length - pad);
}

const pending = (item: WecomResource, quoted: boolean): PendingAttachment => ({
  kind: item.kind, quoted,
  download: async (signal) => {
    const { data, headers } = await downloadBuffer(item.url, { signal, maxBytes: IM_ATTACHMENT_MAX_BYTES + 32 });
    return { data: item.aesKey ? decryptWecomFile(data, item.aesKey) : data, fileName: fileNameFromDisposition(headers?.get("content-disposition")) };
  },
});

export class WecomSource implements ImSource {
  readonly channel = "wecom" as const;
  private client: InstanceType<typeof WSClient> | null = null;
  private stopped = false;
  private seen = new SeenSet();
  private inbound = new InboundQueue("wecom");
  private abort: AbortController | null = null;

  constructor(private readonly config: WecomConfig) {}

  async start(onTrigger: (message: InboundMessage) => void): Promise<void> {
    this.stopped = false;
    const abort = (this.abort = new AbortController());
    const client = new WSClient({ botId: this.config.botId, secret: this.config.secret, maxReconnectAttempts: -1 });
    client.on("message", (frame: WsFrame<BaseMessage>) => {
      void this.inbound.push(async () => { const msg = await this.translate(frame, abort.signal); if (msg) onTrigger(msg); });
    });
    client.on("event.template_card_event", (frame) => {
      const a = readWecomRequestAction(frame.body);
      if (this.stopped || !a || !(this.config.allowUsers.includes(a.senderId) || (a.group && this.config.allowChats.includes(a.chatId)))) return;
      onTrigger({
        origin: { channel: "wecom", accountId: this.config.botId, chatId: a.chatId, senderId: a.senderId },
        threadKey: `wecom:chat:${a.chatId}`, sender: `wecom:${a.senderId}`,
        text: t("server.engine.imCardSubmission"), title: t("server.engine.imCardSubmission"), imCardSubmission: a.submission,
      });
    });
    this.client = client;
    client.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort?.abort();
    this.abort = null;
    try { this.client?.disconnect(); } catch (error) { console.error("[superagent] wecom disconnect failed", error); }
    this.client = null;
  }

  async send(origin: TriggerOrigin, text: string): Promise<null> {
    if (!this.client) throw new Error("wecom source is not started");
    const result = await this.client.sendMessage(origin.chatId, { msgtype: "markdown", markdown: { content: text } });
    if (result.errcode !== 0) throw new Error(`wecom send rejected (${result.errcode})`);
    return null;
  }

  async sendRequestCard(origin: TriggerOrigin, card: ImRequestCard): Promise<null | undefined> {
    const template_card = wecomRequestCard(card);
    if (!template_card) return undefined;
    if (!this.client) throw new Error("wecom source is not started");
    const result = await this.client.sendMessage(origin.chatId, { msgtype: "template_card", template_card });
    if (result.errcode !== 0) throw new Error(`wecom card rejected (${result.errcode})`);
    return null;
  }

  async translate(frame: WsFrame<BaseMessage>, signal?: AbortSignal): Promise<InboundMessage | null> {
    if (this.stopped) return null;
    const m = frame?.body;
    const reqId = frame?.headers?.req_id;
    if (!m || typeof reqId !== "string" || !m.from?.userid || !m.msgid || this.seen.check(m.msgid)) return null;
    const isGroup = m.chattype === "group";
    const chatId = isGroup ? m.chatid : m.from.userid;
    if (!chatId || (!this.config.allowUsers.includes(m.from.userid) && !(isGroup && this.config.allowChats.includes(chatId)))) return null;
    const parsed = parseWecomContent(m);
    const text = parsed.text.replace(/^@\S+\s?/, "").trim();
    const quoted = m.quote ? parseWecomContent(m.quote as QuoteContent) : null;
    let attachments = parsed.resources.map((r) => pending(r, false));
    if (!attachments.length && quoted) attachments = quoted.resources.map((r) => pending(r, true));
    const saved = attachments.length ? await saveAttachments("wecom", m.msgid, attachments, { signal, inboxDir: this.config.inboxDir?.() }) : [];
    const quoteText = quoted?.text.trim();
    const body = joinLines([
      text, parsed.note, ...saved.map((a) => describeSavedAttachment("wecom", a)),
      quoteText ? t("server.note.quotedMessage", { text: truncate(quoteText.replace(/\s*\n\s*/g, " "), 300) }) : null,
    ]);
    if (!body) return null;
    const headline = text || parsed.note || attachments.map((a) => describePendingAttachment("wecom", a)).join(" ") || body;
    return {
      origin: { channel: "wecom", accountId: this.config.botId, chatId, messageId: m.msgid, replyRef: reqId, senderId: m.from.userid, senderName: null },
      threadKey: `wecom:chat:${chatId}`,
      title: t(isGroup ? "server.title.wecomGroup" : "server.title.wecomDirect", { text: truncate(headline, 40) }),
      text: body, sender: `wecom:${m.from.userid}`,
    };
  }
}
