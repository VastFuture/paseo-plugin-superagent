import qrcode from "qrcode-generator";
import { clearTimeout, setTimeout } from "node:timers";
import type { WeixinLoginSnapshot } from "../shared/weixin";
import { sleepAbortable } from "./im";
import { isAbortError, weixinGet, weixinPost, WEIXIN_API_BASE, type QrCodeResponse, type QrStatusResponse } from "./weixin-api";
import type { WeixinAccount } from "./weixin-store";
import { t } from "./i18n";

const BOT_TYPE = "3", LOGIN_TIMEOUT_MS = 8 * 60_000, QR_FETCH_TIMEOUT_MS = 15_000, QR_POLL_TIMEOUT_MS = 35_000, MAX_QR_CODES = 3;
const IDLE: WeixinLoginSnapshot = { phase: "idle", qrUrl: null, qrModules: null, message: null };

export interface WeixinLoginDeps {
  loadAccount(): Promise<WeixinAccount | null>;
  onConfirmed(account: WeixinAccount): Promise<void>;
}

interface Session {
  abort: AbortController; qrcode: string; qrUrl: string; qrModules: string[]; codes: number;
  baseUrl: string; pendingCode: string | null; wakeForCode: (() => void) | null;
}

export function qrModules(text: string): string[] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => (qr.isDark(r, c) ? "1" : "0")).join(""));
}

export class WeixinLogin {
  private session: Session | null = null;
  private starting: AbortController | null = null;
  private state: WeixinLoginSnapshot = IDLE;

  constructor(private readonly deps: WeixinLoginDeps, private readonly pollIntervalMs = 1_000) {}

  snapshot(): WeixinLoginSnapshot { return { ...this.state }; }

  async start(): Promise<WeixinLoginSnapshot> {
    this.cancel();
    const abort = (this.starting = new AbortController());
    this.state = { ...IDLE, phase: "starting", message: t("server.weixinLogin.fetching") };
    let qr: { qrcode: string; qrUrl: string };
    try { qr = await this.fetchQr(abort.signal); }
    catch (error) {
      if (this.starting === abort) {
        this.starting = null;
        this.state = { ...IDLE, phase: "failed", message: t("server.weixinLogin.fetchFailed", { error: error instanceof Error ? error.message : String(error) }) };
      }
      return this.snapshot();
    }
    if (this.starting !== abort) return this.snapshot();
    this.starting = null;
    const session: Session = { abort, ...qr, qrModules: qrModules(qr.qrUrl), codes: 1, baseUrl: WEIXIN_API_BASE, pendingCode: null, wakeForCode: null };
    this.session = session;
    this.show(session, "waiting", t("server.weixinLogin.scan"));
    void this.run(session).catch((error) => {
      console.error("[superagent] weixin login loop failed", error);
      this.finish(session, "failed", t("server.weixinLogin.loopFailed"));
    });
    return this.snapshot();
  }

  verify(code: string): WeixinLoginSnapshot {
    const trimmed = code.trim();
    if (!this.session || this.state.phase !== "need_verify" || !trimmed) return this.snapshot();
    this.session.pendingCode = trimmed;
    this.show(this.session, "verifying", t("server.weixinLogin.verifying"));
    this.session.wakeForCode?.();
    return this.snapshot();
  }

  cancel(): WeixinLoginSnapshot {
    if (this.starting) { this.starting.abort(); this.starting = null; this.state = { ...IDLE, message: t("server.weixinLogin.cancelled") }; }
    if (this.session) { const s = this.session; this.session = null; s.abort.abort(); s.wakeForCode?.(); this.state = { ...IDLE, message: t("server.weixinLogin.cancelled") }; }
    return this.snapshot();
  }

  private show(s: Session, phase: WeixinLoginSnapshot["phase"], message: string) {
    if (this.session === s) this.state = { phase, qrUrl: s.qrUrl, qrModules: s.qrModules, message };
  }

  private finish(s: Session, phase: "confirmed" | "failed", message: string) {
    if (this.session !== s) return;
    this.session = null;
    s.abort.abort();
    this.state = { ...IDLE, phase, message };
  }

  private async fetchQr(signal: AbortSignal): Promise<{ qrcode: string; qrUrl: string }> {
    const existing = await this.deps.loadAccount().catch(() => null);
    const res = await weixinPost<QrCodeResponse>(WEIXIN_API_BASE, `ilink/bot/get_bot_qrcode?bot_type=${BOT_TYPE}`, { local_token_list: existing ? [existing.token] : [] }, { timeoutMs: QR_FETCH_TIMEOUT_MS, signal });
    if (!res.qrcode || !res.qrcode_img_content) throw new Error(t("server.weixinLogin.noQr"));
    return { qrcode: res.qrcode, qrUrl: res.qrcode_img_content };
  }

  private async pollStatus(s: Session, code: string | null): Promise<QrStatusResponse> {
    const ep = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(s.qrcode)}${code ? `&verify_code=${encodeURIComponent(code)}` : ""}`;
    try { return await weixinGet<QrStatusResponse>(s.baseUrl, ep, { timeoutMs: QR_POLL_TIMEOUT_MS, signal: s.abort.signal }); }
    catch (error) {
      if (!isAbortError(error)) console.warn(`[superagent] weixin login status poll failed: ${error instanceof Error ? error.message : String(error)}`);
      return { status: "wait" };
    }
  }

  private async run(s: Session): Promise<void> {
    const { signal } = s.abort;
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    let awaitingCode = false;
    while (!signal.aborted && Date.now() < deadline) {
      if (awaitingCode && !s.pendingCode) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, Math.max(0, deadline - Date.now()));
          function done() { clearTimeout(timer); s.wakeForCode = null; resolve(); }
          s.wakeForCode = done;
        });
        continue;
      }
      const sentCode = s.pendingCode;
      const status = await this.pollStatus(s, sentCode);
      if (signal.aborted) return;
      if (status.status === "scaned") { awaitingCode = false; s.pendingCode = null; this.show(s, "scanned", t("server.weixinLogin.scanned")); }
      else if (status.status === "need_verifycode") {
        if (!sentCode && s.pendingCode) continue;
        awaitingCode = true;
        s.pendingCode = null;
        this.show(s, "need_verify", t(sentCode ? "server.weixinLogin.codeMismatch" : "server.weixinLogin.enterCode"));
        continue;
      } else if (status.status === "expired" || status.status === "verify_code_blocked") {
        awaitingCode = false; s.pendingCode = null;
        if (++s.codes > MAX_QR_CODES) return this.finish(s, "failed", t("server.weixinLogin.qrExhausted"));
        try { const qr = await this.fetchQr(signal); Object.assign(s, qr, { qrModules: qrModules(qr.qrUrl), baseUrl: WEIXIN_API_BASE }); }
        catch (error) { if (!signal.aborted) this.finish(s, "failed", t("server.weixinLogin.refreshFailed", { error: error instanceof Error ? error.message : String(error) })); return; }
        this.show(s, "waiting", t(status.status === "expired" ? "server.weixinLogin.qrExpired" : "server.weixinLogin.codeBlocked"));
      } else if (status.status === "scaned_but_redirect") {
        if (status.redirect_host) s.baseUrl = `https://${status.redirect_host}`;
      } else if (status.status === "binded_redirect") {
        const existing = await this.deps.loadAccount().catch(() => null);
        return this.finish(s, existing ? "confirmed" : "failed", t(existing ? "server.weixinLogin.boundLocal" : "server.weixinLogin.boundElsewhere"));
      } else if (status.status === "confirmed") {
        if (!status.bot_token || !status.ilink_bot_id) return this.finish(s, "failed", t("server.weixinLogin.noCredentials"));
        const account: WeixinAccount = { botId: status.ilink_bot_id, token: status.bot_token, baseUrl: status.baseurl?.trim() || WEIXIN_API_BASE, userId: status.ilink_user_id ?? null, savedAt: new Date().toISOString() };
        try { await this.deps.onConfirmed(account); }
        catch (error) { console.error("[superagent] weixin account save failed", error); return this.finish(s, "failed", t("server.weixinLogin.saveFailed")); }
        return this.finish(s, "confirmed", t("server.weixinLogin.loggedIn", { botId: account.botId }));
      }
      await sleepAbortable(this.pollIntervalMs, signal);
    }
    if (!signal.aborted) this.finish(s, "failed", t("server.weixinLogin.timeout"));
  }
}
