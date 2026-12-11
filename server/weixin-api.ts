import { randomBytes } from "node:crypto";
import { abortableTimeout } from "./im";

export const WEIXIN_API_BASE = "https://ilinkai.weixin.qq.com";
const ILINK_APP_ID = "bot", PROTOCOL_VERSION = "2.4.10", BOT_AGENT = "PaseoSuperagent/0.1.0";
export const WeixinMessageType = { USER: 1, BOT: 2 } as const;
export const WeixinItemType = { TEXT: 1, IMAGE: 2, VOICE: 3, FILE: 4, VIDEO: 5 } as const;
export const WeixinMessageState = { FINISH: 2 } as const;
export const WEIXIN_STALE_TOKEN_ERRCODE = -14;

export interface WeixinCdnMedia { encrypt_query_param?: string; aes_key?: string; full_url?: string }
export interface WeixinMessageItem {
  type?: number; msg_id?: string; text_item?: { text?: string };
  voice_item?: { text?: string; media?: WeixinCdnMedia };
  image_item?: { media?: WeixinCdnMedia; aeskey?: string };
  file_item?: { media?: WeixinCdnMedia; file_name?: string; len?: string };
  video_item?: { media?: WeixinCdnMedia };
  ref_msg?: { svr_id?: string; title?: string; message_item?: WeixinMessageItem };
}
export interface WeixinMessage {
  message_id?: string; from_user_id?: string; to_user_id?: string; group_id?: string;
  message_type?: number; message_state?: number; item_list?: WeixinMessageItem[];
  context_token?: string; create_time_ms?: number;
}
export interface GetUpdatesResponse { ret?: number; errcode?: number; errmsg?: string; msgs?: WeixinMessage[]; get_updates_buf?: string; longpolling_timeout_ms?: number }
export interface SendMessageResponse { ret?: number; errcode?: number; errmsg?: string; message_id?: string }
export interface QrCodeResponse { qrcode?: string; qrcode_img_content?: string }
export type QrStatus = "wait" | "scaned" | "confirmed" | "expired" | "scaned_but_redirect" | "need_verifycode" | "verify_code_blocked" | "binded_redirect";
export interface QrStatusResponse { status?: QrStatus; bot_token?: string; ilink_bot_id?: string; baseurl?: string; ilink_user_id?: string; redirect_host?: string }
export interface RequestOptions { token?: string; timeoutMs: number; signal?: AbortSignal }

export const baseInfo = () => ({ channel_version: PROTOCOL_VERSION, bot_agent: BOT_AGENT });

const [maj = 0, min = 0, pat = 0] = PROTOCOL_VERSION.split(".").map((n) => Number.parseInt(n, 10) || 0);
const CLIENT_VERSION = String(((maj & 0xff) << 16) | ((min & 0xff) << 8) | (pat & 0xff));
const APP_HEADERS = { "iLink-App-Id": ILINK_APP_ID, "iLink-App-ClientVersion": CLIENT_VERSION };

const LOSSLESS_IDS = /(?<=[{,]\s*)"(message_id|msg_id|svr_id)"(\s*:\s*)(-?\d+)/g;
export const parseWeixinJson = <T>(raw: string): T => JSON.parse(raw.replace(LOSSLESS_IDS, '"$1"$2"$3"')) as T;
export const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

async function req<T>(baseUrl: string, endpoint: string, init: RequestInit, options: RequestOptions): Promise<T> {
  const { signal, cleanup } = abortableTimeout(options.timeoutMs, options.signal);
  try {
    const res = await fetch(new URL(endpoint, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`), { ...init, signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`weixin ${endpoint} failed: HTTP ${res.status}`);
    return parseWeixinJson<T>(text || "{}");
  } finally { cleanup(); }
}

export const weixinPost = <T>(baseUrl: string, endpoint: string, body: Record<string, unknown>, options: RequestOptions): Promise<T> =>
  req<T>(baseUrl, endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": Buffer.from(String(randomBytes(4).readUInt32BE(0)), "utf-8").toString("base64"),
      ...APP_HEADERS, ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: JSON.stringify(body),
  }, options);

export const weixinGet = <T>(baseUrl: string, endpoint: string, options: RequestOptions): Promise<T> =>
  req<T>(baseUrl, endpoint, { method: "GET", headers: APP_HEADERS }, options);
