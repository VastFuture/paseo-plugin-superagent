import { truncate, type TriggerOrigin } from "../shared/model";
import { SeenSet, type DropHandler, type ImSource, type InboundDrop, type InboundMessage } from "./im";
import {
  channelLabel, describePendingAttachment, describeSavedAttachment, fileNameFromDisposition,
  InboundQueue, joinLines, readStream, saveAttachments, withTimeout, type AttachmentKind, type PendingAttachment,
} from "./im-attachments";
import { t } from "./i18n";
import { feishuRequestCard, readFeishuRequestAction } from "./im-cards";
import type { ImRequestCard } from "./im-requests";

type LarkModule = typeof import("@larksuiteoapi/node-sdk");
let larkModule: LarkModule | null = null;
async function loadLark(): Promise<LarkModule> {
  if (larkModule) return larkModule;
  (globalThis as { __dirname?: string }).__dirname ??= process.cwd();
  return (larkModule = (await import("@larksuiteoapi/node-sdk")) as LarkModule);
}

interface FeishuConfig { appId: string; appSecret: string; allowUsers: string[]; allowChats: string[]; observeGroups: boolean; inboxDir?: () => string }
interface LarkMessageEvent {
  sender?: { sender_id?: { open_id?: string }; sender_type?: string };
  message?: { message_id?: string; root_id?: string | null; parent_id?: string | null; chat_id?: string; chat_type?: string; message_type?: string; content?: string; mentions?: Array<{ key?: string; id?: { open_id?: string }; name?: string }> };
}
interface LarkApiMessage { message_id?: string; msg_type?: string; upper_message_id?: string; body?: { content?: string } }
export interface FeishuResource { kind: AttachmentKind; key: string; type: "image" | "file"; fileName?: string }
export interface FeishuContent { text: string; resources: FeishuResource[]; note?: string; ignore?: boolean }

const MERGE_FORWARD_LISTED = 50, MERGE_FORWARD_LINE_CHARS = 300, BOT_INFO_TIMEOUT_MS = 5_000, BOT_INFO_RETRY_MS = 30_000;
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => Boolean(v && typeof v === "object" && !Array.isArray(v));
const str = (v: unknown) => (typeof v === "string" ? v : "");
const parseJson = (s: string | undefined): Json | null => { try { const p = JSON.parse(s ?? "{}"); return isObject(p) ? p : null; } catch { return null; } };

function parsePost(body: Json): FeishuContent {
  let post = body;
  if (!Array.isArray(post.content)) {
    const loc = Object.values(body).find((v): v is Json => isObject(v) && Array.isArray(v.content));
    if (loc) post = loc;
  }
  const resources: FeishuResource[] = [], lines: string[] = [];
  if (str(post.title).trim()) lines.push(str(post.title).trim());
  for (const para of Array.isArray(post.content) ? post.content : []) {
    let line = "";
    for (const el of Array.isArray(para) ? (para as Json[]) : []) {
      if (el?.tag === "text" || el?.tag === "md") line += str(el.text);
      else if (el?.tag === "a") line += el.href && el.href !== el.text ? `${str(el.text)}(${str(el.href)})` : str(el.text);
      else if (el?.tag === "at") line += str(el.user_id);
      else if (el?.tag === "code_block") line += `\n\`\`\`${str(el.language).toLowerCase()}\n${str(el.text)}\n\`\`\`\n`;
      else if (el?.tag === "hr") line += "\n---\n";
      else if (el?.tag === "img" && str(el.image_key)) resources.push({ kind: "image", key: str(el.image_key), type: "image" });
      else if (el?.tag === "media" && str(el.file_key)) resources.push({ kind: "video", key: str(el.file_key), type: "file" });
    }
    if (line.trim()) lines.push(line.trim());
  }
  return { text: lines.join("\n"), resources };
}

const CARD_SKIP = new Set(["hr", "chart", "input", "overflow", "date_picker", "picker_time", "picker_datetime", "select_static", "multi_select_static", "select_person", "multi_select_person", "select_img"]);

const cleanCardMd = (text: string, names: Record<string, string>) => text
  .replace(/<at\s+(?:id|user_id|open_id)=["']?([^"'\s>]+)["']?\s*>([^<]*)<\/at>/g, (_, id: string, inner: string) =>
    `@${inner.trim() || names[id] || (id === "all" ? t("server.feishu.card.everyone") : t("server.feishu.card.user"))}`)
  .replace(/<br\s*\/?>/gi, "\n")
  .replace(/<\/?(?:font|text_tag|link|local_datetime|number_tag|u|s|i|b|strong|em)\b[^>]*>/gi, "");

function findCardUrl(node: unknown, depth = 0): string {
  if (depth > 4) return "";
  if (Array.isArray(node)) { for (const x of node) { const u = findCardUrl(x, depth + 1); if (u) return u; } return ""; }
  if (!isObject(node)) return "";
  for (const k of ["url", "default_url", "pc_url", "pcURL"]) if (/^https?:\/\//.test(str(node[k]))) return str(node[k]);
  for (const k of ["multi_url", "behaviors", "actions", "action", "property"]) { const u = findCardUrl(node[k], depth + 1); if (u) return u; }
  return "";
}

function walkCard(root: unknown, names: Record<string, string>): { lines: string[]; hasLink: boolean } {
  const lines: string[] = [];
  let hasLink = false;
  const inline = (node: unknown): string | null => {
    if (!isObject(node)) return null;
    const p = isObject(node.property) ? node.property : node;
    if (["plain_text", "lark_md", "markdown", "text"].includes(str(node.tag))) {
      if (typeof p.content === "string") return cleanCardMd(p.content, names);
      if (typeof p.text === "string") return p.text;
      return Array.isArray(p.elements) ? p.elements.map((c) => inline(c) ?? "").join("") : "";
    }
    if (node.tag === "at" || node.tag === "person") {
      const id = str(p.userID) || str(p.user_id) || str(p.id);
      return `@${names[id] || str(p.user_name) || t("server.feishu.card.user")}`;
    }
    if (node.tag === "a" || node.tag === "link") {
      const label = str(p.content) || str(p.text), url = findCardUrl(p);
      return url && url !== label ? `${label}(${url})` : label;
    }
    return null;
  };
  const walk = (node: unknown, depth = 0): void => {
    if (depth > 40) return;
    if (Array.isArray(node)) { for (const c of node) walk(c, depth + 1); return; }
    if (!isObject(node)) return;
    const txt = inline(node);
    if (txt !== null) { if (txt.trim()) lines.push(txt.trim()); return; }
    const tag = str(node.tag);
    if (CARD_SKIP.has(tag)) return;
    const p = isObject(node.property) ? node.property : node;
    if (tag === "img" || tag === "image" || tag === "img_combination") { lines.push(t("server.feishu.card.image")); return; }
    if (tag === "button") {
      const label = inline(p.text)?.trim() || t("server.feishu.card.button"), url = findCardUrl(p);
      if (url) hasLink = true;
      lines.push(url ? `[${label}](${url})` : t("server.feishu.card.buttonNoLink", { label }));
      return;
    }
    if (tag === "div") { walk(p.text, depth + 1); walk(p.fields, depth + 1); walk(p.extra, depth + 1); return; }
    for (const [k, v] of Object.entries(p)) {
      if (k === "config") continue;
      if (/^i18n/i.test(k)) { if (isObject(v)) walk(v.zh_cn ?? Object.values(v)[0], depth + 1); continue; }
      walk(v, depth + 1);
    }
  };
  walk(root);
  return { lines, hasLink };
}

export function parseFeishuCard(body: Json): string | null {
  let card = body;
  const names: Record<string, string> = {};
  if (typeof body.json_card === "string") {
    card = parseJson(body.json_card) ?? {};
    const atUsers = isObject(body.json_attachment) ? body.json_attachment.at_users : null;
    for (const [id, u] of Object.entries(isObject(atUsers) ? atUsers : {})) if (isObject(u) && str(u.content)) names[id] = str(u.content);
  }
  let title: string, lines: string[], hasLink = false;
  if (typeof card.title === "string" && Array.isArray(card.elements) && card.elements.every(Array.isArray)) {
    const post = parsePost({ title: "", content: card.elements });
    title = card.title.trim();
    lines = post.text ? post.text.split("\n") : [];
  } else {
    title = walkCard(card.header, names).lines.join(" ");
    ({ lines, hasLink } = walkCard(Object.fromEntries(Object.entries(card).filter(([k]) => k !== "header")), names));
  }
  if (!hasLink) {
    const link = findCardUrl(card.card_link) || (isObject(card.config) ? findCardUrl(card.config.cardLink ?? card.config.card_link) : "");
    if (link) lines.push(t("server.feishu.card.open", { link }));
  }
  return title || lines.length ? truncate(joinLines([t("server.feishu.card.header", { title: title ? ` ${title}` : "" }), ...lines]), 4000) : null;
}

export function parseFeishuContent(messageType: string, content: string | undefined): FeishuContent {
  if (messageType === "sticker") return { text: "", resources: [], ignore: true };
  if (messageType === "merge_forward") return { text: "", resources: [], note: t("server.feishu.mergeForward") };
  if (messageType === "share_chat") return { text: "", resources: [], note: t("server.feishu.groupCard") };
  if (messageType === "share_user") return { text: "", resources: [], note: t("server.feishu.userCard") };
  const body = parseJson(content);
  if (!body) return { text: "", resources: [], note: t("server.note.unparsable", { channel: channelLabel("feishu"), type: messageType }) };
  switch (messageType) {
    case "text": return { text: str(body.text), resources: [] };
    case "post": return parsePost(body);
    case "image": return { text: "", resources: str(body.image_key) ? [{ kind: "image", key: str(body.image_key), type: "image" }] : [] };
    case "file": return { text: "", resources: str(body.file_key) ? [{ kind: "file", key: str(body.file_key), type: "file", fileName: str(body.file_name) || undefined }] : [] };
    case "audio": return { text: "", resources: str(body.file_key) ? [{ kind: "audio", key: str(body.file_key), type: "file" }] : [] };
    case "media": return { text: "", resources: str(body.file_key) ? [{ kind: "video", key: str(body.file_key), type: "file", fileName: str(body.file_name) || undefined }] : [] };
    case "location": return { text: "", resources: [], note: t("server.feishu.location", { name: str(body.name) }).trim() };
    case "folder": return { text: "", resources: [], note: t("server.feishu.folder", { name: str(body.file_name) ? ` ${str(body.file_name)}` : "" }) };
    case "interactive": return { text: "", resources: [], note: parseFeishuCard(body) ?? t("server.feishu.cardEmpty") };
    default: return { text: "", resources: [], note: t("server.note.unsupported", { channel: channelLabel("feishu"), type: messageType }) };
  }
}

const titleText = (text: string) => truncate(text.replace(/\s+/g, " ").trim(), 40);
const stripMentions = (text: string) => text.replace(/@_user_\d+/g, "").trim();

export class FeishuSource implements ImSource {
  readonly channel = "feishu" as const;
  private client: InstanceType<LarkModule["Client"]> | null = null;
  private wsClient: InstanceType<LarkModule["WSClient"]> | null = null;
  private stopped = false;
  private seen = new SeenSet();
  private inbound = new InboundQueue("feishu");
  private abort: AbortController | null = null;
  private botOpenId: string | null = null;
  private nextBotLookupAt = 0;

  constructor(private readonly config: FeishuConfig) {}

  async start(onTrigger: (message: InboundMessage) => void, onDrop?: (drop: InboundDrop) => void): Promise<void> {
    this.stopped = false;
    const abort = (this.abort = new AbortController());
    const lark = await loadLark();
    this.botOpenId = null;
    this.nextBotLookupAt = 0;
    this.client = new lark.Client({ appId: this.config.appId, appSecret: this.config.appSecret, appType: lark.AppType.SelfBuild, domain: lark.Domain.Feishu });
    this.wsClient = new lark.WSClient({ appId: this.config.appId, appSecret: this.config.appSecret, loggerLevel: lark.LoggerLevel.warn, domain: lark.Domain.Feishu });
    const dispatcher = new lark.EventDispatcher({}).register({
      "im.message.receive_v1": async (data: LarkMessageEvent) => {
        void this.inbound.push(async () => { const msg = await this.translate(data, onDrop, abort.signal); if (msg) onTrigger(msg); });
      },
      "card.action.trigger": async (data: unknown) => {
        const a = readFeishuRequestAction(data);
        if (this.stopped || !a || !(this.config.allowUsers.includes(a.senderId) || this.config.allowChats.includes(a.chatId))) return;
        onTrigger({
          origin: { channel: "feishu", accountId: this.config.appId, chatId: a.chatId, senderId: a.senderId, messageId: a.messageId },
          threadKey: `feishu:chat:${a.chatId}`, sender: `feishu:${a.senderId}`,
          title: t("server.engine.imCardSubmission"), text: t("server.engine.imCardSubmission"), imCardSubmission: a.submission,
        });
      },
    });
    await this.wsClient.start({ eventDispatcher: dispatcher });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort?.abort();
    this.abort = null;
    try { this.wsClient?.close({ force: true }); } finally { this.wsClient = null; this.client = null; }
  }

  send(origin: TriggerOrigin, text: string): Promise<string | null> { return this.sendMessage(origin, "text", { text }); }
  async sendRequestCard(origin: TriggerOrigin, card: ImRequestCard): Promise<string | null | undefined> {
    const body = feishuRequestCard(card);
    return body ? this.sendMessage(origin, "interactive", body) : undefined;
  }

  private async sendMessage(origin: TriggerOrigin, msg_type: "text" | "interactive", body: object): Promise<string | null> {
    const client = this.requireClient(), content = JSON.stringify(body);
    const result = origin.messageId
      ? await client.im.v1.message.reply({ path: { message_id: origin.messageId }, data: { msg_type, content } })
      : await client.im.v1.message.create({ params: { receive_id_type: "chat_id" }, data: { receive_id: origin.chatId, msg_type, content } });
    if (result.code !== 0) throw new Error(`feishu ${origin.messageId ? "reply" : "send"} rejected (${result.code})`);
    return result.data?.message_id ?? null;
  }

  private requireClient() { if (!this.client) throw new Error("feishu source is not started"); return this.client; }

  private async resolveBotOpenId(signal?: AbortSignal): Promise<string | null> {
    const client = this.client;
    if (this.botOpenId || !client || signal?.aborted || Date.now() < this.nextBotLookupAt) return this.botOpenId;
    this.nextBotLookupAt = Date.now() + BOT_INFO_RETRY_MS;
    try {
      const res = await withTimeout(client.request<{ code: number; bot?: { open_id?: string } }>({ method: "GET", url: "/open-apis/bot/v3/info", timeout: BOT_INFO_TIMEOUT_MS, signal }), BOT_INFO_TIMEOUT_MS);
      if (this.client !== client || signal?.aborted) return null;
      if (res.code === 0 && typeof res.bot?.open_id === "string" && res.bot.open_id.trim()) return (this.botOpenId = res.bot.open_id);
    } catch { if (this.client !== client || signal?.aborted) return null; }
    console.warn("[superagent] could not resolve Feishu bot identity; group mentions remain unverified");
    return null;
  }

  private async fetchMessages(messageId: string): Promise<LarkApiMessage[] | null> {
    const res = (await withTimeout(this.requireClient().im.v1.message.get({ path: { message_id: messageId }, params: { card_msg_content_type: "raw_card_content" } }), 15_000)) as unknown as { code?: number; data?: { items?: LarkApiMessage[] } };
    return res.code === 0 ? (res.data?.items ?? []) : null;
  }

  private pending(messageId: string, r: FeishuResource, quoted: boolean): PendingAttachment {
    return {
      kind: r.kind, fileName: r.fileName, quoted,
      download: async (signal) => {
        const res = await withTimeout(this.requireClient().im.v1.messageResource.get({ path: { message_id: messageId, file_key: r.key }, params: { type: r.type } }));
        return { data: await readStream(res.getReadableStream(), { signal }), fileName: fileNameFromDisposition(((res.headers ?? {}) as Record<string, string | undefined>)["content-disposition"]) };
      },
    };
  }

  private async mergeForwardLines(messageId: string): Promise<string[]> {
    let items: LarkApiMessage[] | null;
    try { items = await this.fetchMessages(messageId); }
    catch (error) { return [t("server.feishu.forwardReadFailedWith", { error: error instanceof Error ? error.message : String(error) })]; }
    if (!items) return [t("server.feishu.forwardReadFailed")];
    const children = items.filter((i) => i.message_id !== messageId);
    const lines = [t("server.feishu.forwardHeader", { count: children.length })];
    let hasAttachments = false;
    for (const child of children.slice(0, MERGE_FORWARD_LISTED)) {
      const parsed = parseFeishuContent(child.msg_type ?? "", child.body?.content);
      if (parsed.ignore) continue;
      if (parsed.resources.length) hasAttachments = true;
      const summary = [stripMentions(parsed.text), parsed.note, ...parsed.resources.map((r) => describePendingAttachment("feishu", r))]
        .filter(Boolean).join(" ").replace(/\s*\n\s*/g, " ");
      if (summary) lines.push(`  - ${truncate(summary, MERGE_FORWARD_LINE_CHARS)}`);
    }
    if (children.length > MERGE_FORWARD_LISTED) lines.push(t("server.feishu.forwardMore", { count: children.length - MERGE_FORWARD_LISTED }));
    if (hasAttachments) lines.push(t("server.feishu.forwardNoAttachments"));
    return lines;
  }

  async translate(data: LarkMessageEvent, onDrop?: DropHandler, signal?: AbortSignal): Promise<InboundMessage | null> {
    if (this.stopped) return null;
    const m = data.message, senderOpenId = data.sender?.sender_id?.open_id;
    if (!m?.chat_id || !m.message_id || !senderOpenId) return null;
    if (data.sender?.sender_type && data.sender.sender_type !== "user") return null;
    if (this.seen.check(m.message_id)) return null;
    if (!this.config.allowUsers.includes(senderOpenId) && !this.config.allowChats.includes(m.chat_id)) return null;
    const msgType = m.message_type ?? "";
    let parsed = parseFeishuContent(msgType, m.content);
    if (parsed.ignore) return null;
    if (msgType === "interactive") {
      try {
        const item = (await this.fetchMessages(m.message_id))?.[0];
        const note = item?.msg_type === "interactive" ? parseFeishuCard(parseJson(item.body?.content) ?? {}) : null;
        if (note) parsed = { text: "", resources: [], note };
      } catch (error) { console.warn(`[superagent] feishu card ${m.message_id} lookup failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
    const text = stripMentions(parsed.text), mentions = m.mentions ?? [], isGroup = m.chat_type === "group";
    const replyTo = [...new Set([m.parent_id, m.root_id].filter((id): id is string => Boolean(id)))];
    const threadKey = m.root_id ? `feishu:chat:${m.chat_id}:root:${m.root_id}` : `feishu:chat:${m.chat_id}`;
    const origin: TriggerOrigin = { channel: "feishu", accountId: this.config.appId, chatId: m.chat_id, messageId: m.message_id, senderId: senderOpenId, senderName: null };
    const summary = joinLines([text, parsed.note, ...parsed.resources.map((r) => describePendingAttachment("feishu", r))]);
    const botOpenId = isGroup && mentions.length ? await this.resolveBotOpenId(signal) : null;
    if (this.stopped || signal?.aborted) return null;
    const observe = isGroup && !(botOpenId && mentions.some((x) => x.id?.open_id === botOpenId));
    const chatTitle = (s: string) => t(isGroup ? "server.title.feishuGroup" : "server.title.feishuDirect", { text: s });
    if (observe) {
      if (!summary) return null;
      if (!this.config.observeGroups) {
        onDrop?.({ origin, threadKey, title: chatTitle(titleText(summary)), text: summary, sender: `feishu:${senderOpenId}`, reason: t("server.filter.notMentioned"), replyTo });
        return null;
      }
      return { origin, threadKey, title: chatTitle(titleText(summary)), text: summary, sender: `feishu:${senderOpenId}`, context: true, replyTo };
    }
    const forwarded = msgType === "merge_forward" ? await this.mergeForwardLines(m.message_id) : [];
    let pendingList = parsed.resources.map((r) => this.pending(m.message_id!, r, false));
    if (!pendingList.length && m.parent_id) {
      try {
        const parent = (await this.fetchMessages(m.parent_id))?.[0];
        if (parent && parent.msg_type !== "merge_forward") {
          pendingList = parseFeishuContent(parent.msg_type ?? "", parent.body?.content).resources.map((r) => this.pending(m.parent_id!, r, true));
        }
      } catch (error) { console.warn(`[superagent] feishu quoted message ${m.parent_id} lookup failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
    const saved = pendingList.length ? await saveAttachments("feishu", m.message_id, pendingList, { signal, inboxDir: this.config.inboxDir?.() }) : [];
    const body = joinLines([text, ...(forwarded.length ? forwarded : [parsed.note]), ...saved.map((a) => describeSavedAttachment("feishu", a))]);
    return body ? { origin, threadKey, title: chatTitle(titleText(text || summary || body)), text: body, sender: `feishu:${senderOpenId}`, replyTo } : null;
  }
}
