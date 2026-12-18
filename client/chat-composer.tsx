import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type NativeSyntheticEvent, type TextInputKeyPressEventData } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import type { Tone } from "../shared/labels";
import { TYPE, mix } from "../shared/design";
import { newId, type WorkerCommandTarget } from "../shared/model";
import type { ChatMetrics } from "./chat-messages";
import { pickWebImages, readWebHistory, readWebSendShortcut, subscribeWebImagePaste, writeWebHistory, type PickedImage } from "./web";
import { chatTokens, HAIRLINE, radius, space, toneColor, WEB_TRANSITION, withAlpha, type Theme } from "./ui";
import { filterCommands, useWorkerCommands, WorkerCommands, type CommandWorker } from "./worker-commands";
import { useT } from "./i18n";

const MAX_INPUT_HEIGHT = 200;
const HISTORY_LIMIT = 50;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const drafts = new Map<string, string>();
const commandDrafts = new Map<string, { key: string; requested: boolean; target: WorkerCommandTarget | null; threadId?: string }>();
const failedDrafts = new Map<string, { text: string; workerCommand: WorkerCommandTarget | null; images?: PickedImage[] }>();
const sentHistory = new Map<string, string[]>();
const historyFor = (key: string): string[] => {
  const cached = sentHistory.get(key);
  if (cached) return cached;
  const stored = readWebHistory(key);
  sentHistory.set(key, stored);
  return stored;
};
const imageBytes = (data: string) => Math.floor(data.length * 3 / 4);

type WebKeyPressEvent = NativeSyntheticEvent<TextInputKeyPressEventData & {
  shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; keyCode?: number;
}>;

export interface ComposerHint { icon: string; label: string; tone?: Tone }

export function ChatComposer({ theme, layout, metrics, placeholder, hint, disabledReason, draftKey, hostId, threadId, commandWorkers, onSubmit }: {
  theme: Theme; layout: PluginHostProps["layout"]; metrics: ChatMetrics; placeholder: string;
  hint: ComposerHint; disabledReason: string | null; draftKey: string; hostId: string; threadId: string | null;
  commandWorkers?: readonly CommandWorker[]; onSubmit(text: string, workerCommand?: WorkerCommandTarget, images?: PickedImage[], preparedThreadId?: string): Promise<boolean>;
}) {
  const t = useT();
  const workers = commandWorkers ?? [];
  const [commandDraft] = useState(() => {
    const saved = commandDrafts.get(draftKey) ?? { key: newId("draft"), requested: false, target: null };
    commandDrafts.set(draftKey, saved);
    return saved;
  });
  const [text, setTextState] = useState(() => drafts.get(draftKey) ?? "");
  const [workerCommand, setWorkerCommandState] = useState<WorkerCommandTarget | null>(commandDraft.target);
  const setWorkerCommand = (target: WorkerCommandTarget | null) => { commandDraft.target = target; setWorkerCommandState(target); };
  const [images, setImages] = useState<PickedImage[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  // Only the leading token is meaningful: argument edits must not drop a pinned Worker.
  const tokenOf = (value: string) => (value.startsWith("/") ? value.slice(1).split(" ")[0] : "");
  const commandToken = useRef(tokenOf(text));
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
  const [failed, setFailedState] = useState<{ text: string; workerCommand: WorkerCommandTarget | null; images?: PickedImage[] } | null>(() => failedDrafts.get(draftKey) ?? null);
  const setFailed = (value: { text: string; workerCommand: WorkerCommandTarget | null; images?: PickedImage[] } | null) => {
    if (value) failedDrafts.set(draftKey, value); else failedDrafts.delete(draftKey);
    setFailedState(value);
  };
  const [focused, setFocused] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyDraft = useRef("");
  const resetHistory = () => { setHistoryIndex(-1); historyDraft.current = ""; };
  const [slashActive, setSlashActive] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const web = layout.platform === "web";
  const fullwidthSlash = String.fromCharCode(0xFF0F);
  const changeText = (val: string) => { resetHistory(); setSlashDismissed(false); setSlashActive(0); setText(val); if (val.startsWith("/") || val.startsWith(fullwidthSlash)) commandDraft.requested = true; };
  const rawSlash = text.startsWith("/") || text.startsWith(fullwidthSlash);
  const slashAfter = rawSlash ? text.slice(1) : "";
  const slashQuery = rawSlash && !/\s/.test(slashAfter) ? slashAfter : null;
  const slashOpen = slashQuery !== null && !slashDismissed;
  const commandQuery = useWorkerCommands(hostId, threadId, workers[0], slashOpen && !disabledReason, commandDraft.key);
  const catalog = commandQuery.data;
  useEffect(() => { if (catalog?.threadId) commandDraft.threadId = catalog.threadId; }, [catalog?.threadId, commandDraft]);
  const commandWorker = catalog?.ticketId && catalog.agentId ? { id: catalog.ticketId, title: catalog.title ?? "Worker", workerAgentId: catalog.agentId } : workers[0];
  const filteredCommands = slashQuery === null ? [] : filterCommands(commandQuery.data?.commands ?? [], slashQuery);
  const commandsLoading = commandQuery.isPending === true || (!commandQuery.data && !commandQuery.isError);
  const commandsError = commandQuery.isError ? String(commandQuery.error ?? "") : commandQuery.data?.error ?? null;
  const chooseCommand = (worker: CommandWorker, command: string) => {
    resetHistory();
    setSlashDismissed(false);
    setSlashActive(0);
    commandToken.current = command;
    setText(`/${command} `);
    setWorkerCommand({ ticketId: worker.id, agentId: worker.workerAgentId });
  };
  const minHeight = web ? metrics.bubble.lineHeight * 2 + 4 : metrics.bubble.lineHeight + 9;
  const height = Math.min(MAX_INPUT_HEIGHT, Math.max(minHeight, contentHeight));
  const canSend = Boolean(text.trim()) && !busy && !disabledReason;

  const addImages = (picked: PickedImage[]) => {
    if (!picked.length) return;
    const next = [...images];
    let error: string | null = null;
    for (const image of picked) {
      if (!image.data || !image.mimeType.startsWith("image/")) { error = t("chat.composer.imagesOnly"); continue; }
      if (next.length >= MAX_IMAGES) { error = t("chat.composer.imageLimit", { count: MAX_IMAGES }); break; }
      if (imageBytes(image.data) > MAX_IMAGE_BYTES) { error = t("chat.composer.imageTooLarge", { size: "10 MiB" }); continue; }
      const total = next.reduce((sum, item) => sum + imageBytes(item.data), 0) + imageBytes(image.data);
      if (total > MAX_TOTAL_IMAGE_BYTES) { error = t("chat.composer.imageTotal", { size: "20 MiB" }); continue; }
      next.push(image);
    }
    setImages(next);
    setImageError(error);
  };
  const pickImages = async () => { setImageError(null); addImages(await pickWebImages()); };
  const removeImage = (index: number) => { setImages(images.filter((_, i) => i !== index)); setImageError(null); };
  useEffect(() => web ? subscribeWebImagePaste(focused, (picked) => { setImageError(null); addImages(picked); }) : undefined, [web, focused, images, t]);

  const send = async () => {
    const value = text.trim();
    if (!value || busy || disabledReason) return;
    const target = workerCommand;
    const pending = images;
    setBusy(true);
    setText("");
    setImages([]);
    setImageError(null);
    resetHistory();
    try {
      let preparedThreadId = !threadId ? catalog?.threadId ?? commandDraft.threadId : undefined;
      if (!threadId && commandDraft.requested && !preparedThreadId) {
        const result = await commandQuery.refetch({ cancelRefetch: false });
        if (!result.data?.threadId || result.error) { setFailed({ text: value, workerCommand: target, ...(pending.length ? { images: pending } : {}) }); return; }
        preparedThreadId = result.data.threadId;
        commandDraft.threadId = preparedThreadId;
      }
      const ok = await onSubmit(value, target ?? undefined, pending.length ? pending : undefined, preparedThreadId);
      if (ok) {
        commandDrafts.delete(draftKey);
        const list = historyFor(draftKey);
        if (list[list.length - 1] !== value) list.push(value);
        const trimmed = list.slice(-HISTORY_LIMIT);
        sentHistory.set(draftKey, trimmed);
        writeWebHistory(draftKey, trimmed);
      } else setFailed({ text: value, workerCommand: target, ...(pending.length ? { images: pending } : {}) });
    } finally { setBusy(false); }
  };

  const onKeyPress = (event: WebKeyPressEvent) => {
    const n = event.nativeEvent;
    if (n.isComposing || n.keyCode === 229) return;
    if (slashOpen) {
      if (n.key === "Escape") { setSlashDismissed(true); event.preventDefault(); return; }
      if (filteredCommands.length) {
        const active = Math.min(slashActive, filteredCommands.length - 1);
        if (n.key === "ArrowDown") { setSlashActive((active + 1) % filteredCommands.length); event.preventDefault(); return; }
        if (n.key === "ArrowUp") { setSlashActive((active - 1 + filteredCommands.length) % filteredCommands.length); event.preventDefault(); return; }
        if ((n.key === "Enter" && !n.shiftKey) || n.key === "Tab") {
          event.preventDefault();
          chooseCommand(commandWorker!, filteredCommands[active].name);
          return;
        }
      }
    }
    if (n.key === "ArrowUp" || n.key === "ArrowDown") {
      const list = historyFor(draftKey);
      if (!list.length) return;
      if (n.key === "ArrowUp") {
        if (historyIndex < 0 && text !== "") return;
        if (historyIndex < 0) historyDraft.current = text;
        const next = historyIndex < 0 ? list.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(next);
        setSlashDismissed(false);
        setSlashActive(0);
        setWorkerCommand(null);
        setText(list[next]);
        event.preventDefault();
        return;
      }
      if (historyIndex < 0) return;
      event.preventDefault();
      if (historyIndex < list.length - 1) {
        setHistoryIndex(historyIndex + 1);
        setSlashDismissed(false);
        setSlashActive(0);
        setWorkerCommand(null);
        setText(list[historyIndex + 1]);
      } else {
        setHistoryIndex(-1);
        setSlashDismissed(false);
        setSlashActive(0);
        setWorkerCommand(null);
        setText(historyDraft.current);
      }
      return;
    }
    if (n.key !== "Enter" || n.shiftKey || layout.compact) return;
    if (readWebSendShortcut() === "mod-enter" && !n.metaKey && !n.ctrlKey) return;
    event.preventDefault();
    void send();
  };

  const preparedHint = !threadId && catalog?.threadId && commandWorker
    ? { icon: "CornerDownRight", label: t("chat.hint.direct", { title: commandWorker.title }) } : hint;
  const status = disabledReason ? { icon: "TriangleAlert", label: disabledReason, tone: "warning" as Tone } : preparedHint;
  const statusColor = status.tone && status.tone !== "default" ? toneColor(status.tone, theme) : theme.colors.foregroundMuted;
  const inputFont = { fontSize: metrics.bubble.size, lineHeight: metrics.bubble.lineHeight };
  const tokens = chatTokens(theme);

  return (
    <View style={{ paddingHorizontal: layout.compact ? space.md : space.lg, paddingBottom: layout.compact ? space.md : space.lg, alignItems: "center" }}>
      <View style={{ width: "100%", maxWidth: metrics.maxWidth, position: "relative", zIndex: 20 }}>
        {slashOpen ? (
          <WorkerCommands worker={commandWorker} visible={filteredCommands} filter={slashQuery ?? ""}
            activeIndex={Math.min(slashActive, Math.max(0, filteredCommands.length - 1))} loading={commandsLoading} error={commandsError}
            theme={theme} onPick={chooseCommand} onRetry={() => void commandQuery.refetch?.()} onHover={setSlashActive} />
        ) : null}
        <View style={{
          width: "100%", gap: layout.compact ? space.sm : space.md,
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
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyPress={web ? onKeyPress : undefined}
            style={{ height, padding: 0, margin: 0, color: theme.colors.foreground, textAlignVertical: "top", ...inputFont, ...(web ? { outlineStyle: "none" } as object : {}) }} />
        </View>
        {images.length || imageError ? (
          <View style={{ gap: 6 }}>
            {images.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                {images.map((image, index) => (
                  <View key={`${image.name ?? "image"}-${index}`} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.chip, borderWidth: HAIRLINE, borderColor: theme.colors.border, backgroundColor: theme.colors.surface2 }}>
                    <Icon name="Image" size={12} color={theme.colors.foregroundMuted} />
                    <Text numberOfLines={1} style={{ maxWidth: 160, color: theme.colors.foreground, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{image.name ?? "image"}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("chat.composer.removeImage")} hitSlop={6} onPress={() => removeImage(index)}>
                      <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}
            {imageError ? <Text style={{ color: theme.colors.statusDanger, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{imageError}</Text> : null}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name={status.icon} size={13} color={statusColor} />
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: statusColor, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{status.label}</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {web ? (
              <Pressable accessibilityRole="button" accessibilityLabel={t("chat.composer.attachImage")} hitSlop={6} onPress={() => void pickImages()}
                style={({ pressed }) => ({ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}>
                <Icon name="Paperclip" size={16} color={theme.colors.foregroundMuted} />
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel={t("chat.composer.send")} accessibilityState={{ disabled: !canSend }} disabled={!canSend} hitSlop={6}
              onPress={() => void send()}
              style={({ pressed }) => ({ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center",
                backgroundColor: canSend ? theme.colors.accent : tokens.pressed, opacity: pressed ? 0.85 : 1, ...WEB_TRANSITION })}>
              <Icon name="ArrowUp" size={16} color={canSend ? theme.colors.accentForeground : theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        </View>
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
          setImages(failed.images ?? []);
          setImageError(null);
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
