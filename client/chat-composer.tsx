import { useRef, useState } from "react";
import { Pressable, Text, View, type NativeSyntheticEvent, type TextInputKeyPressEventData } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import type { Tone } from "../shared/labels";
import { TYPE, mix } from "../shared/design";
import type { WorkerCommandTarget } from "../shared/model";
import type { ChatMetrics } from "./chat-messages";
import { readWebSendShortcut } from "./web";
import { chatTokens, HAIRLINE, radius, space, toneColor, WEB_TRANSITION, withAlpha, type Theme } from "./ui";
import { WorkerCommands, type CommandWorker } from "./worker-commands";
import { useT } from "./i18n";

const MAX_INPUT_HEIGHT = 200;
const HISTORY_LIMIT = 50;
const drafts = new Map<string, string>();
const failedDrafts = new Map<string, { text: string; workerCommand: WorkerCommandTarget | null }>();
const sentHistory = new Map<string, string[]>();

type WebKeyPressEvent = NativeSyntheticEvent<TextInputKeyPressEventData & {
  shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; keyCode?: number;
}>;

export interface ComposerHint { icon: string; label: string; tone?: Tone }

export function ChatComposer({ theme, layout, metrics, placeholder, hint, disabledReason, draftKey, hostId, threadId, commandWorkers, onSubmit }: {
  theme: Theme; layout: PluginHostProps["layout"]; metrics: ChatMetrics; placeholder: string;
  hint: ComposerHint; disabledReason: string | null; draftKey: string; hostId: string; threadId: string | null;
  commandWorkers?: readonly CommandWorker[]; onSubmit(text: string, workerCommand?: WorkerCommandTarget): Promise<boolean>;
}) {
  const t = useT();
  const workers = commandWorkers ?? [];
  const [text, setTextState] = useState(() => drafts.get(draftKey) ?? "");
  const [workerCommand, setWorkerCommand] = useState<WorkerCommandTarget | null>(null);
  const commandToken = useRef("");
  // Only the leading token is meaningful: argument edits must not drop a pinned Worker.
  const tokenOf = (value: string) => (value.startsWith("/") ? value.slice(1).split(" ")[0] : "");
  const setText = (val: string) => {
    const token = tokenOf(val);
    if (token !== commandToken.current) setWorkerCommand(null);
    commandToken.current = token;
    setTextState((cur) => {
      if (val) drafts.set(draftKey, val); else drafts.delete(draftKey);
      return val;
    });
  };
  const [busy, setBusy] = useState(false);
  const [failed, setFailedState] = useState<{ text: string; workerCommand: WorkerCommandTarget | null } | null>(() => failedDrafts.get(draftKey) ?? null);
  const setFailed = (value: { text: string; workerCommand: WorkerCommandTarget | null } | null) => {
    if (value) failedDrafts.set(draftKey, value); else failedDrafts.delete(draftKey);
    setFailedState(value);
  };
  const [focused, setFocused] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyDraft = useRef("");
  const resetHistory = () => { setHistoryIndex(-1); historyDraft.current = ""; };
  const changeText = (val: string) => { resetHistory(); setText(val); };
  const web = layout.platform === "web";
  const minHeight = web ? metrics.bubble.lineHeight * 2 + 4 : metrics.bubble.lineHeight + 9;
  const height = Math.min(MAX_INPUT_HEIGHT, Math.max(minHeight, contentHeight));
  const canSend = Boolean(text.trim()) && !busy && !disabledReason;

  const send = async () => {
    const value = text.trim();
    if (!value || busy || disabledReason) return;
    const target = workerCommand;
    setBusy(true);
    setText("");
    resetHistory();
    try {
      if (await onSubmit(value, target ?? undefined)) {
        const list = sentHistory.get(draftKey) ?? [];
        if (list[list.length - 1] !== value) list.push(value);
        sentHistory.set(draftKey, list.slice(-HISTORY_LIMIT));
      } else setFailed({ text: value, workerCommand: target });
    } finally { setBusy(false); }
  };

  const onKeyPress = (event: WebKeyPressEvent) => {
    const n = event.nativeEvent;
    if (n.isComposing || n.keyCode === 229) return;
    if (n.key === "ArrowUp" || n.key === "ArrowDown") {
      const list = sentHistory.get(draftKey) ?? [];
      if (!list.length) return;
      if (n.key === "ArrowUp") {
        if (historyIndex < 0 && text !== "") return;
        if (historyIndex < 0) historyDraft.current = text;
        const next = historyIndex < 0 ? list.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(next);
        setWorkerCommand(null);
        setText(list[next]);
        event.preventDefault();
        return;
      }
      if (historyIndex < 0) return;
      event.preventDefault();
      if (historyIndex < list.length - 1) {
        setHistoryIndex(historyIndex + 1);
        setWorkerCommand(null);
        setText(list[historyIndex + 1]);
      } else {
        setHistoryIndex(-1);
        setWorkerCommand(null);
        setText(historyDraft.current);
      }
      return;
    }
    if (n.key !== "Enter" || n.shiftKey) return;
    if (readWebSendShortcut() === "mod-enter" && !n.metaKey && !n.ctrlKey) return;
    event.preventDefault();
    void send();
  };

  const status = disabledReason ? { icon: "TriangleAlert", label: disabledReason, tone: "warning" as Tone } : hint;
  const statusColor = status.tone && status.tone !== "default" ? toneColor(status.tone, theme) : theme.colors.foregroundMuted;
  const inputFont = { fontSize: metrics.bubble.size, lineHeight: metrics.bubble.lineHeight };
  const tokens = chatTokens(theme);

  return (
    <View style={{ paddingHorizontal: layout.compact ? space.md : space.lg, paddingBottom: layout.compact ? space.md : space.lg, alignItems: "center" }}>
      {text.startsWith("/") && workers.length ? <View style={{ width: "100%", maxWidth: metrics.maxWidth, backgroundColor: theme.colors.surface1, borderRadius: radius.bubble, borderWidth: HAIRLINE, borderColor: theme.colors.border, padding: space.md }}>
        <WorkerCommands hostId={hostId} threadId={threadId ?? ""} workers={workers} theme={theme}
          onPick={(worker, command) => { resetHistory(); commandToken.current = command; setText(`/${command} `); setWorkerCommand({ ticketId: worker.id, agentId: worker.workerAgentId }); }} />
      </View> : null}
      <View style={{
        width: "100%", maxWidth: metrics.maxWidth, gap: layout.compact ? space.sm : space.md,
        paddingTop: layout.compact ? 10 : 14, paddingBottom: layout.compact ? space.sm : 10, paddingHorizontal: layout.compact ? space.md : space.lg,
        borderRadius: radius.bubble, borderWidth: HAIRLINE,
        borderColor: focused ? mix(theme.colors.border, theme.colors.foregroundMuted, 0.5) : tokens.card.pillBorder,
        backgroundColor: theme.colors.surface1, ...WEB_TRANSITION, ...(focused ? tokens.card.shadowHover : tokens.card.shadow),
      }}>
        <View>
          <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" selectable={false}
            onLayout={(e) => setContentHeight(e.nativeEvent.layout.height)} style={{ position: "absolute", left: 0, right: 0, top: 0, opacity: 0, ...inputFont }}>
            {!text ? " " : text.endsWith("\n") ? `${text} ` : text}
          </Text>
          <TextInput value={text} onChangeText={changeText} placeholder={placeholder} placeholderTextColor={withAlpha(theme.colors.foregroundMuted, 0.75)}
            accessibilityLabel={t("chat.composer.inputA11y")} multiline scrollEnabled={contentHeight > MAX_INPUT_HEIGHT}
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyPress={web && !layout.compact ? onKeyPress : undefined}
            style={{ height, padding: 0, margin: 0, color: theme.colors.foreground, textAlignVertical: "top", ...inputFont, ...(web ? { outlineStyle: "none" } as object : {}) }} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name={status.icon} size={13} color={statusColor} />
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: statusColor, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{status.label}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t("chat.composer.send")} accessibilityState={{ disabled: !canSend }} disabled={!canSend} hitSlop={6}
            onPress={() => void send()}
            style={({ pressed }) => ({ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center",
              backgroundColor: canSend ? theme.colors.accent : tokens.pressed, opacity: pressed ? 0.85 : 1, ...WEB_TRANSITION })}>
            <Icon name="ArrowUp" size={16} color={canSend ? theme.colors.accentForeground : theme.colors.foregroundMuted} />
          </Pressable>
        </View>
      </View>
      {failed ? <View style={{ width: "100%", maxWidth: metrics.maxWidth, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm, paddingTop: space.sm }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{t("sidebar.workbench.failedDraft")}</Text>
          <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{failed.text}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("sidebar.workbench.restore")} onPress={() => {
          if (text.trim()) return;
          resetHistory();
          setText(failed.text);
          setWorkerCommand(failed.workerCommand);
          setFailed(null);
        }} hitSlop={6}>
          <Text style={{ color: theme.colors.accent, fontSize: TYPE.caption.size, fontWeight: "600" }}>{t("sidebar.workbench.restore")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t("sidebar.workbench.discard")} onPress={() => setFailed(null)} hitSlop={6}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size }}>{t("sidebar.workbench.discard")}</Text>
        </Pressable>
      </View> : null}
    </View>
  );
}