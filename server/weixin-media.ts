import { createDecipheriv } from "node:crypto";
import { formatSize } from "./archive";
import { downloadBuffer, IM_ATTACHMENT_MAX_BYTES, type PendingAttachment } from "./im-attachments";
import { WeixinItemType, type WeixinCdnMedia, type WeixinMessageItem } from "./weixin-api";
import { t } from "./i18n";

export const WEIXIN_CDN_BASE = "https://novac2c.cdn.weixin.qq.com/c2c";
export type WeixinMediaKind = "image" | "file" | "video";

export interface WeixinMediaRef {
  kind: WeixinMediaKind; media: WeixinCdnMedia; aesKey?: string; fileName?: string; declaredBytes?: number; quoted: boolean;
}

function mediaRefOf(item: WeixinMessageItem, quoted: boolean): WeixinMediaRef | null {
  if (item.type === WeixinItemType.IMAGE) {
    const img = item.image_item ?? {};
    const aesKey = img.aeskey ? Buffer.from(img.aeskey, "hex").toString("base64") : img.media?.aes_key;
    return { kind: "image", media: img.media ?? {}, aesKey: aesKey || undefined, quoted };
  }
  if (item.type === WeixinItemType.FILE) {
    const f = item.file_item ?? {}, declared = Number.parseInt(f.len ?? "", 10);
    return { kind: "file", media: f.media ?? {}, aesKey: f.media?.aes_key || undefined, fileName: f.file_name?.trim() || undefined, declaredBytes: Number.isFinite(declared) ? declared : undefined, quoted };
  }
  if (item.type === WeixinItemType.VIDEO) {
    const v = item.video_item ?? {};
    return { kind: "video", media: v.media ?? {}, aesKey: v.media?.aes_key || undefined, quoted };
  }
  return null;
}

export function weixinMediaRefs(items: WeixinMessageItem[] = []): WeixinMediaRef[] {
  const own = items.map((i) => mediaRefOf(i, false)).filter((r): r is WeixinMediaRef => r !== null);
  return own.length ? own : items.map((i) => (i.ref_msg?.message_item ? mediaRefOf(i.ref_msg.message_item, true) : null)).filter((r): r is WeixinMediaRef => r !== null);
}

export function parseWeixinAesKey(aesKeyBase64: string): Buffer {
  const decoded = Buffer.from(aesKeyBase64, "base64");
  if (decoded.length === 16) return decoded;
  const ascii = decoded.toString("ascii");
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(ascii)) return Buffer.from(ascii, "hex");
  throw new Error(t("server.crypto.badKeyLength", { length: decoded.length }));
}

export async function downloadWeixinMedia(ref: WeixinMediaRef, signal?: AbortSignal): Promise<Buffer> {
  const url = ref.media.full_url || (ref.media.encrypt_query_param ? `${WEIXIN_CDN_BASE}/download?encrypted_query_param=${encodeURIComponent(ref.media.encrypt_query_param)}` : null);
  if (!url) throw new Error(t("server.weixin.noCdnParam"));
  if (!ref.aesKey && ref.kind !== "image") throw new Error(t("server.weixin.noDecryptKey"));
  const key = ref.aesKey ? parseWeixinAesKey(ref.aesKey) : null;
  if (ref.declaredBytes !== undefined && ref.declaredBytes > IM_ATTACHMENT_MAX_BYTES) {
    throw new Error(t("server.attachment.tooLarge", { limit: formatSize(IM_ATTACHMENT_MAX_BYTES), size: formatSize(ref.declaredBytes) }));
  }
  const { data } = await downloadBuffer(url, { signal, label: "CDN ", maxBytes: IM_ATTACHMENT_MAX_BYTES + 16 });
  if (!key) return data;
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

export const weixinPendingAttachment = (ref: WeixinMediaRef): PendingAttachment => ({
  kind: ref.kind, fileName: ref.fileName, quoted: ref.quoted,
  download: async (signal) => ({ data: await downloadWeixinMedia(ref, signal) }),
});
