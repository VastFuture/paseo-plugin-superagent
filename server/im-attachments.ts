import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { clearTimeout, setTimeout } from "node:timers";
import { beijingDate, type TriggerOrigin } from "../shared/model";
import { formatSize, inspectArchive } from "./archive";
import { abortableTimeout, resolveImInboxDir } from "./im";
import { t } from "./i18n";

export const IM_ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;
export const IM_DOWNLOAD_TIMEOUT_MS = 120_000;
const FILE_NAME_MAX_BYTES = 200;

export type AttachmentKind = "image" | "file" | "video" | "audio";
type Channel = TriggerOrigin["channel"];

export const channelLabel = (channel: Channel): string => t(`server.attachment.channel.${channel}`);
const label = (channel: Channel, kind: AttachmentKind, quoted: boolean) =>
  t(quoted ? "server.attachment.quotedLabel" : "server.attachment.label", { channel: channelLabel(channel), kind: t(`server.attachment.kind.${kind}`) });

export interface PendingAttachment {
  kind: AttachmentKind;
  fileName?: string;
  quoted: boolean;
  download: (signal?: AbortSignal) => Promise<{ data: Buffer; fileName?: string }>;
}

export interface SavedAttachment {
  kind: AttachmentKind; quoted: boolean; name: string | null; path: string | null; bytes: number | null; error: string | null; details: string[];
}

class DownloadError extends Error {}
const tooLarge = (bytes: number) =>
  new DownloadError(t("server.attachment.tooLarge", { limit: formatSize(IM_ATTACHMENT_MAX_BYTES), size: formatSize(bytes) }));

export async function downloadBuffer(
  url: string,
  options: { init?: RequestInit; signal?: AbortSignal; label?: string; timeoutMs?: number; maxBytes?: number } = {},
): Promise<{ data: Buffer; headers: Headers | null }> {
  const timeoutMs = options.timeoutMs ?? IM_DOWNLOAD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? IM_ATTACHMENT_MAX_BYTES;
  const { signal, cleanup } = abortableTimeout(timeoutMs, options.signal);
  try {
    const res = await fetch(url, { ...options.init, signal });
    if (!res.ok) throw new DownloadError(t("server.attachment.httpFailed", { label: options.label ?? "", status: res.status }));
    const headers = res.headers ?? null;
    const declared = Number(headers?.get("content-length"));
    if (declared > maxBytes) throw tooLarge(declared);
    let data: Buffer;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel().catch(() => {}); throw tooLarge(size); }
        chunks.push(Buffer.from(value));
      }
      data = Buffer.concat(chunks);
    } else {
      data = Buffer.from(await res.arrayBuffer());
    }
    if (data.length > maxBytes) throw tooLarge(data.length);
    return { data, headers };
  } catch (error) {
    if (error instanceof DownloadError) throw error;
    if (signal.aborted) throw new Error(options.signal?.aborted ? t("server.attachment.cancelled") : t("server.attachment.timeout", { seconds: timeoutMs / 1000 }));
    throw error;
  } finally { cleanup(); }
}

export function readStream(stream: Readable, options: { signal?: AbortSignal; timeoutMs?: number; maxBytes?: number } = {}): Promise<Buffer> {
  const timeoutMs = options.timeoutMs ?? IM_DOWNLOAD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? IM_ATTACHMENT_MAX_BYTES;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0, settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (error) { stream.destroy(); reject(error); } else resolve(Buffer.concat(chunks));
    };
    const timer = setTimeout(() => finish(new Error(t("server.attachment.timeout", { seconds: timeoutMs / 1000 }))), timeoutMs);
    timer.unref?.();
    const onAbort = () => finish(new Error(t("server.attachment.cancelled")));
    if (options.signal?.aborted) return onAbort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      if ((size += buf.length) > maxBytes) return finish(tooLarge(size));
      chunks.push(buf);
    });
    stream.on("end", () => finish());
    stream.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
  });
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs = IM_DOWNLOAD_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(t("server.attachment.timeout", { seconds: timeoutMs / 1000 }))), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

export function fileNameFromDisposition(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const raw = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)?.[1]
    ?? /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;\s]+)/.exec(header)?.slice(1).find(Boolean);
  if (!raw) return undefined;
  try { return decodeURIComponent(raw.trim()); } catch { return raw.trim(); }
}

export function safeFileName(raw: string | undefined): string | null {
  const base = (raw ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/^[.\s]+/, "");
  if (!cleaned) return null;
  if (Buffer.byteLength(cleaned) <= FILE_NAME_MAX_BYTES) return cleaned;
  const ext = path.extname(cleaned);
  const keepExt = ext && Buffer.byteLength(ext) <= 20 ? ext : "";
  const stem = Array.from(keepExt ? cleaned.slice(0, -ext.length) : cleaned);
  while (stem.length && Buffer.byteLength(stem.join("") + keepExt) > FILE_NAME_MAX_BYTES) stem.pop();
  return stem.join("") + keepExt;
}

function sniffExtension(kind: AttachmentKind, data: Buffer): string {
  const s = (a: number, b: number) => data.subarray(a, b).toString("latin1");
  if (data[0] === 0xff && data[1] === 0xd8) return ".jpg";
  if (data.subarray(0, 4).toString("hex") === "89504e47") return ".png";
  if (s(0, 3) === "GIF") return ".gif";
  if (s(0, 4) === "RIFF" && s(8, 12) === "WEBP") return ".webp";
  if (s(0, 4) === "RIFF" && s(8, 12) === "WAVE") return ".wav";
  if (s(0, 4) === "OggS") return ".ogg";
  if (s(0, 5) === "#!AMR") return ".amr";
  if (s(0, 6) === "#!SILK" || s(1, 7) === "#!SILK") return ".silk";
  if (s(0, 3) === "ID3") return ".mp3";
  if (s(4, 8) === "ftyp") return kind === "audio" ? ".m4a" : ".mp4";
  if (s(0, 4) === "%PDF") return ".pdf";
  return kind === "image" ? ".jpg" : kind === "video" ? ".mp4" : ".bin";
}

export async function saveAttachments(
  channel: Channel,
  messageId: string | null,
  pending: PendingAttachment[],
  options: { signal?: AbortSignal; now?: Date; inboxDir?: string } = {},
): Promise<SavedAttachment[]> {
  const folder = (messageId ?? "").replace(/[^0-9A-Za-z_-]/g, "") || randomUUID();
  const dir = path.join(options.inboxDir ?? resolveImInboxDir(""), channel, beijingDate(options.now ?? new Date()), folder);
  const used = new Set<string>();
  const results: SavedAttachment[] = [];
  for (const [index, item] of pending.entries()) {
    const wanted = safeFileName(item.fileName);
    try {
      const { data, fileName } = await item.download(options.signal);
      const served = safeFileName(fileName);
      const named = served && !path.extname(served) ? `${served}${sniffExtension(item.kind, data)}` : served;
      let name = wanted ?? named ?? `${item.kind}-${index + 1}${sniffExtension(item.kind, data)}`;
      const ext = path.extname(name), stem = ext ? name.slice(0, -ext.length) : name;
      for (let n = 2; used.has(name); n++) name = `${stem} (${n})${ext}`;
      used.add(name);
      const file = path.join(dir, name);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(file, data, { mode: 0o600 });
      const details = item.kind === "file" ? await inspectArchive(file, data, name) : [];
      results.push({ kind: item.kind, quoted: item.quoted, name, path: file, bytes: data.length, error: null, details });
      console.log(`[superagent] ${channel} ${item.kind} saved: ${file} (${data.length} bytes)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ kind: item.kind, quoted: item.quoted, name: wanted, path: null, bytes: null, error: message, details: [] });
      console.warn(`[superagent] ${channel} ${item.kind} ${wanted ?? ""} download failed: ${message}`);
    }
  }
  return results;
}

export function describeSavedAttachment(channel: Channel, a: SavedAttachment): string {
  const head = label(channel, a.kind, a.quoted);
  if (a.path) return [t("server.attachment.saved", { head, name: a.name ?? "", size: formatSize(a.bytes ?? 0), path: a.path }), ...a.details].join("\n");
  return t("server.attachment.failed", { head, name: a.name ? ` ${a.name}` : "", error: a.error ?? "" });
}

export const describePendingAttachment = (channel: Channel, a: { kind: AttachmentKind; fileName?: string; quoted?: boolean }): string => {
  const name = safeFileName(a.fileName);
  return `${label(channel, a.kind, a.quoted ?? false)}${name ? ` ${name}` : ""}`;
};

export const joinLines = (parts: Array<string | null | undefined>): string =>
  parts.filter((p): p is string => Boolean(p && p.trim())).join("\n").trim();

export class InboundQueue {
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly channel: Channel) {}
  push(task: () => Promise<void>): Promise<void> {
    return (this.tail = this.tail.then(task).catch((e) => console.error(`[superagent] ${this.channel} inbound message handling failed`, e)));
  }
}
