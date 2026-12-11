import { useState } from "react";
import { Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, ExternalLink, SettingsAction, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { RpcInput } from "@getpaseo/plugin";
import { superagentWeixinAccountRpc, superagentWeixinStatusRpc } from "../shared/rpc";
import { weixinLoginActive, type WeixinStatus } from "../shared/weixin";
import type { Translate } from "../shared/i18n";
import { useT } from "./i18n";
import { Button, fontSize, radius, space, type Theme } from "./ui";

const QR_CELL = 5, QR_QUIET = 4;

const clock = (iso: string | null) => {
  const d = iso ? new Date(iso) : null;
  return !d || Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

function QrMatrix({ modules }: { modules: string[] }) {
  return (
    <View style={{ alignSelf: "center", padding: QR_CELL * QR_QUIET, backgroundColor: "#ffffff", borderRadius: radius.md }}>
      {modules.map((row, ri) => {
        const runs: { dark: boolean; len: number }[] = [];
        for (const ch of row) {
          const dark = ch === "1", last = runs.at(-1);
          if (last && last.dark === dark) last.len++; else runs.push({ dark, len: 1 });
        }
        return <View key={ri} style={{ flexDirection: "row", height: QR_CELL }}>{runs.map((r, i) => <View key={i} style={{ width: r.len * QR_CELL, height: QR_CELL, backgroundColor: r.dark ? "#000000" : "#ffffff" }} />)}</View>;
      })}
    </View>
  );
}

function sourceLine(status: WeixinStatus, savedEnabled: boolean, t: Translate): string {
  const s = status.source;
  if (!s) return t(savedEnabled ? "weixin.sourceNotRunning" : "weixin.sourceNotEnabled");
  if (s.state === "starting") return t("weixin.sourceStarting");
  if (s.state === "polling") return s.lastInboundAt ? t("weixin.sourcePollingLast", { time: clock(s.lastInboundAt) }) : t("weixin.sourcePolling");
  if (s.state === "retrying") return t("weixin.sourceRetrying", { error: s.lastError ?? t("weixin.networkError") });
  if (s.state === "paused") return s.lastError ?? t("weixin.sourcePaused", { time: clock(s.pausedUntil) });
  return s.lastError ?? t("weixin.sourceStopped");
}

export function WeixinAccountPanel({ hostId, theme, savedEnabled }: { hostId: string; theme: Theme; savedEnabled: boolean }) {
  const t = useT(), fetchStatus = useRpc(superagentWeixinStatusRpc), act = useRpc(superagentWeixinAccountRpc);
  const client = useQueryClient(), toast = useToast(), key = ["superagent", "weixin", hostId];
  const status = useQuery({ queryKey: key, queryFn: () => fetchStatus({}), refetchInterval: (q) => (weixinLoginActive(q.state.data?.login.phase ?? "idle") ? 1500 : 10_000), retry: 1 });
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const run = async (input: RpcInput<typeof superagentWeixinAccountRpc>) => {
    if (busy) return;
    setBusy(true);
    try { client.setQueryData(key, await act(input)); }
    catch (error) { toast.show(error instanceof Error ? error.message : t("weixin.actionFailed"), { variant: "error" }); }
    finally { setBusy(false); }
  };
  if (status.isPending) return <SettingsAction label={t("weixin.accountLabel")} hint={t("weixin.readingHint")} actionLabel={t("weixin.scanLogin")} disabled onPress={() => {}} />;
  if (!status.data) return <SettingsAction label={t("weixin.readFailed")} hint={t("weixin.readFailedHint")} actionLabel={t("weixin.retry")} onPress={() => void status.refetch()} />;

  const { account, login } = status.data, active = weixinLoginActive(login.phase);
  const muted = { color: theme.colors.foregroundMuted, fontSize: fontSize.sm, lineHeight: 18 } as const;
  return (
    <>
      <SettingsAction
        label={account ? t("weixin.loggedIn", { botId: account.botId }) : t("weixin.notLoggedIn")}
        hint={account ? `${account.userId ? t("weixin.scannerAllowed", { userId: account.userId }) : ""}${sourceLine(status.data, savedEnabled, t)}` : t("weixin.loginHint")}
        error={!active && login.phase === "failed" ? login.message : null}
        actionLabel={t(active ? "weixin.newCode" : account ? "weixin.rescan" : "weixin.scanLogin")}
        disabled={busy || login.phase === "starting"} onPress={() => void run({ action: "login" })} />
      {active ? (
        <View style={{ padding: space.lg, gap: space.md }}>
          {login.qrModules ? <QrMatrix modules={login.qrModules} /> : null}
          <Text style={{ color: theme.colors.foreground, fontSize: fontSize.base, lineHeight: 20, textAlign: "center" }}>{login.message ?? t("weixin.scanPrompt")}</Text>
          {login.qrUrl ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", gap: space.sm }}>
              <Text style={muted}>{t("weixin.onPhone")}</Text>
              <ExternalLink href={login.qrUrl}>{t("weixin.openInWeixin")}</ExternalLink>
              <Button theme={theme} size="xs" variant="ghost" icon="Copy" label={t("weixin.copyLink")}
                onPress={() => void copyText(login.qrUrl ?? "").then(() => toast.show(t("weixin.linkCopied"), { variant: "success" }), () => toast.show(t("weixin.copyFailed"), { variant: "error" }))} />
            </View>
          ) : null}
          {login.phase === "need_verify" || login.phase === "verifying" ? (
            <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
              <TextInput accessibilityLabel={t("weixin.codeLabel")} value={code} onChangeText={setCode} keyboardType="number-pad" placeholder={t("weixin.codePlaceholder")}
                placeholderTextColor={theme.colors.foregroundMuted} editable={login.phase === "need_verify" && !busy}
                style={{ flex: 1, height: 32, paddingHorizontal: space.md, borderWidth: 1, borderColor: theme.colors.border, borderRadius: radius.md, backgroundColor: theme.colors.surface0, color: theme.colors.foreground, fontSize: fontSize.base }} />
              <Button theme={theme} variant="primary" label={t("weixin.submit")} disabled={busy || login.phase !== "need_verify" || !code.trim()}
                onPress={() => { void run({ action: "verify", code: code.trim() }); setCode(""); }} />
            </View>
          ) : null}
          <View style={{ alignItems: "center" }}><Button theme={theme} size="xs" variant="ghost" label={t("weixin.cancel")} disabled={busy} onPress={() => void run({ action: "cancel" })} /></View>
        </View>
      ) : null}
      {!active && login.phase === "confirmed" && login.message ? <View style={{ paddingHorizontal: space.lg, paddingBottom: space.md }}><Text style={{ color: theme.colors.statusSuccess, fontSize: fontSize.sm, lineHeight: 18 }}>{login.message}</Text></View> : null}
      {account && !active ? <SettingsAction label={t("weixin.logoutLabel")} hint={t("weixin.logoutHint")} actionLabel={t("weixin.logoutAction")} disabled={busy} onPress={() => void run({ action: "logout" })} /> : null}
    </>
  );
}
