import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Markdown, Modal } from "@getpaseo/plugin/client/ui";
import { basename, extensionOf, lineSuffix, type FileLink } from "../shared/file-links";
import {
  FILE_PREVIEW_LIMITS, MARKDOWN_EXTENSIONS, MAX_STAT_PATHS, codeLanguage, excerptLines, fenceCode,
  fileIconName, formatBytes, type FileKind, type FilePreview,
} from "../shared/file-preview";
import { fullStamp } from "../shared/labels";
import { superagentReadFileRpc, superagentStatFilesRpc } from "../shared/rpc";
import { TYPE } from "../shared/design";
import { Button, chatTokens, CopyButton, HAIRLINE, hueTokens, Notice, radius, space, TextButton, WEB_TRANSITION, type Theme } from "./ui";
import { useT } from "./i18n";

export type FileTarget = Pick<FileLink, "path" | "directory" | "lineStart" | "lineEnd">;

const folderHue = (theme: Theme) => hueTokens(theme, theme.colors.statusWarning, chatTokens(theme).card.background);
export const resolveKind = (link: Pick<FileLink, "directory">, kind: FileKind | undefined): FileKind | "guess-directory" =>
  kind && kind !== "unknown" ? kind : link.directory ? "guess-directory" : "unknown";

export function useFileKinds(hostId: string, linkLists: Iterable<readonly FileLink[]>): Readonly<Record<string, FileKind>> | undefined {
  const stat = useRpc(superagentStatFilesRpc);
  const paths = new Set<string>();
  for (const links of linkLists) for (const l of links) paths.add(l.path);
  const key = [...paths].sort().slice(0, MAX_STAT_PATHS).join("\n");
  return useQuery({
    queryKey: ["superagent", "file-kinds", hostId, key],
    queryFn: () => stat({ paths: key.split("\n") }),
    enabled: key.length > 0, staleTime: 60_000, retry: 1, placeholderData: (prev) => prev,
  }).data?.kinds;
}

export function FileLinkList({ links, kinds, theme, touch, onOpen }: {
  links: readonly FileLink[]; kinds: Readonly<Record<string, FileKind>> | undefined; theme: Theme; touch: boolean; onOpen(target: FileTarget): void;
}) {
  const t = useT();
  const tokens = chatTokens(theme);
  const folder = folderHue(theme);
  if (!links.length) return null;
  const height = touch ? 34 : 30;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
      {links.map((link) => {
        const kind = resolveKind(link, kinds?.[link.path]);
        const directory = kind === "directory" || kind === "guess-directory", missing = kind === "missing";
        const suffix = lineSuffix(link), muted = theme.colors.foregroundMuted;
        return (
          <Pressable key={`${link.path}${suffix}`} accessibilityRole="button" hitSlop={touch ? 4 : 0}
            accessibilityLabel={t(directory ? "chat.file.openFolderA11y" : "chat.file.previewA11y", { path: `${link.path}${suffix}` }) + (missing ? t("chat.file.missingSuffix") : "")}
            onPress={() => onOpen({ ...link, directory })}
            style={({ pressed }) => ({
              flexDirection: "row", alignItems: "center", gap: space.sm, height, maxWidth: "100%",
              paddingLeft: (height - 22) / 2, paddingRight: 10, borderRadius: radius.block, borderWidth: HAIRLINE,
              borderColor: tokens.card.buttonBorder, backgroundColor: pressed ? tokens.card.controlHover : tokens.card.background,
              opacity: missing ? 0.75 : 1, ...WEB_TRANSITION, ...tokens.card.shadow,
            })}>
            <View style={{ width: 22, height: 22, borderRadius: radius.chip, alignItems: "center", justifyContent: "center", backgroundColor: directory ? folder.wash : tokens.card.pillFill }}>
              <Icon name={fileIconName(extensionOf(link.path), kind)} size={14} color={directory ? folder.text : missing ? tokens.row.icon : muted} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: 300, color: missing ? muted : theme.colors.foreground, fontSize: TYPE.label.size, lineHeight: TYPE.label.lineHeight, fontWeight: "500", textDecorationLine: missing ? "line-through" : "none" }}>{link.label}</Text>
            {suffix ? <Text style={{ flexShrink: 0, color: muted, fontSize: TYPE.meta.size, lineHeight: TYPE.meta.lineHeight, fontVariant: ["tabular-nums"] }}>{suffix}</Text>
              : directory ? <Icon name="ChevronRight" size={13} color={muted} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function FilePreviewModal({ target, hostId, theme, onClose }: { target: FileTarget | null; hostId: string; theme: Theme; onClose(): void }) {
  const t = useT();
  const [stack, setStack] = useState<FileTarget[]>(() => (target ? [target] : []));
  useEffect(() => { if (target) setStack([target]); }, [target]);
  const current = stack.at(-1) ?? null;
  const open = Boolean(target);
  const title = current ? `${basename(current.path) || current.path}${lineSuffix(current)}` : t("chat.file.title");
  const icon = current ? <Icon name={fileIconName(extensionOf(current.path), current.directory ? "directory" : "file")} size={16} color={current.directory ? folderHue(theme).text : theme.colors.foregroundMuted} /> : undefined;
  return (
    <Modal title={title} icon={icon} open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Modal.Content>
        {current ? <PreviewBody key={`${current.path}${lineSuffix(current)}`} target={current} hostId={hostId} theme={theme} enabled={open}
          onBack={stack.length > 1 ? () => setStack((items) => items.slice(0, -1)) : null}
          onOpen={(next) => setStack((items) => [...items, next])} /> : null}
      </Modal.Content>
    </Modal>
  );
}

function PreviewBody({ target, hostId, theme, enabled, onBack, onOpen }: {
  target: FileTarget; hostId: string; theme: Theme; enabled: boolean; onBack: (() => void) | null; onOpen(target: FileTarget): void;
}) {
  const t = useT();
  const read = useRpc(superagentReadFileRpc);
  const query = useQuery({ queryKey: ["superagent", "file", hostId, target.path], queryFn: () => read({ path: target.path }), enabled, staleTime: 0, gcTime: 30_000, retry: false, refetchOnWindowFocus: false });
  const preview = query.data;
  const muted = theme.colors.foregroundMuted;
  const caption = { fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight };
  const meta = preview && preview.kind !== "error"
    ? [preview.kind === "directory" ? t("chat.file.items", { count: preview.total }) : formatBytes(preview.size), t("chat.file.modified", { time: fullStamp(preview.modifiedAt) })].join(" · ") : null;
  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: space.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          {onBack ? <Button theme={theme} variant="ghost" size="xs" icon="ArrowLeft" label={t("chat.file.back")} onPress={onBack} /> : null}
          <Text selectable numberOfLines={3} style={{ ...caption, flex: 1, minWidth: 0, color: muted }}>{target.path}</Text>
          <CopyButton theme={theme} text={target.path} label={t("chat.file.copyPath")} />
          <Button theme={theme} variant="ghost" size="xs" icon="RotateCw" accessibilityLabel={t("chat.file.reload")} disabled={query.isFetching} onPress={() => void query.refetch()} />
        </View>
        {meta ? <Text style={{ ...caption, color: muted, fontVariant: ["tabular-nums"] }}>{meta}</Text> : null}
      </View>
      {query.isError ? <Notice theme={theme} tone="danger" title={t("chat.file.readFailed")} description={query.error instanceof Error ? query.error.message : String(query.error)} />
        : !preview ? <View style={{ height: 160 }}><Loading /></View>
        : preview.kind === "text" ? <TextPreview preview={preview} target={target} theme={theme} />
        : preview.kind === "image" ? <ImagePreview preview={preview} />
        : preview.kind === "directory" ? <DirectoryPreview preview={preview} theme={theme} onOpen={onOpen} />
        : preview.kind === "binary" ? <Notice theme={theme} tone="default" title={t("chat.file.cannotPreview")} description={preview.reason === "too_large" ? t("chat.file.imageTooLarge", { size: formatBytes(FILE_PREVIEW_LIMITS.imageBytes) }) : t("chat.file.notText")} />
        : <Notice theme={theme} tone="danger" title={t("chat.file.cannotRead")} description={preview.message} />}
    </View>
  );
}

function TextPreview({ preview, target, theme }: { preview: Extract<FilePreview, { kind: "text" }>; target: FileTarget; theme: Theme }) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  const ext = extensionOf(preview.path), md = MARKDOWN_EXTENSIONS.has(ext);
  const excerpt = useMemo(() => (!md && target.lineStart ? excerptLines(preview.text, target.lineStart, target.lineEnd) : null), [md, preview.text, target.lineStart, target.lineEnd]);
  const shown = excerpt && !showAll ? excerpt.text : preview.text;
  const source = useMemo(() => (md ? shown : fenceCode(shown, codeLanguage(basename(preview.path), ext))), [md, shown, preview.path, ext]);
  const caption = { fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight, color: theme.colors.foregroundMuted };
  if (!preview.text.trim()) return <Text style={caption}>{t("chat.file.emptyFile")}</Text>;
  return (
    <View style={{ gap: space.sm }}>
      {preview.truncated ? <Notice theme={theme} tone="warning" title={t("chat.file.largeFile", { size: formatBytes(FILE_PREVIEW_LIMITS.textBytes) })} /> : null}
      {excerpt ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
          <Text style={{ ...caption, fontVariant: ["tabular-nums"] }}>{showAll ? t("chat.file.allLines", { total: excerpt.total }) : t("chat.file.lineRange", { from: excerpt.from, to: excerpt.to, total: excerpt.total })}</Text>
          <TextButton theme={theme} label={showAll ? t("chat.file.showExcerpt") : t("chat.file.showAll")} onPress={() => setShowAll((v) => !v)} />
        </View>
      ) : null}
      <Markdown>{source}</Markdown>
    </View>
  );
}

function ImagePreview({ preview }: { preview: Extract<FilePreview, { kind: "image" }> }) {
  const [aspectRatio, setAspectRatio] = useState(4 / 3);
  return (
    <Image accessibilityLabel={basename(preview.path)} source={{ uri: `data:${preview.mimeType};base64,${preview.base64}` }} resizeMode="contain"
      onLoad={(e) => { const s = (e.nativeEvent as { source?: { width?: number; height?: number } } | undefined)?.source; if (s?.width && s?.height) setAspectRatio(s.width / s.height); }}
      style={{ width: "100%", aspectRatio, maxHeight: 640, borderRadius: radius.block }} />
  );
}

function DirectoryPreview({ preview, theme, onOpen }: { preview: Extract<FilePreview, { kind: "directory" }>; theme: Theme; onOpen(target: FileTarget): void }) {
  const t = useT();
  const tokens = chatTokens(theme);
  const folder = folderHue(theme);
  const caption = { fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight, color: theme.colors.foregroundMuted };
  if (!preview.entries.length) return <Text style={caption}>{t("chat.file.emptyFolder")}</Text>;
  const join = (name: string) => (preview.path.endsWith("/") ? `${preview.path}${name}` : `${preview.path}/${name}`);
  return (
    <View style={{ gap: 2 }}>
      {preview.entries.map((entry) => (
        <Pressable key={entry.name} accessibilityRole="button" accessibilityLabel={t(entry.directory ? "chat.file.openFolderA11y" : "chat.file.previewA11y", { path: entry.name })}
          onPress={() => onOpen({ path: join(entry.name), directory: entry.directory })}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 32, paddingHorizontal: space.sm, borderRadius: radius.block, backgroundColor: pressed ? tokens.pressed : "transparent", ...WEB_TRANSITION })}>
          <Icon name={fileIconName(extensionOf(entry.name), entry.directory ? "directory" : "file")} size={14} color={entry.directory ? folder.text : theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: TYPE.label.size, lineHeight: TYPE.label.lineHeight }}>{entry.name}</Text>
          {entry.directory ? <Icon name="ChevronRight" size={14} color={theme.colors.foregroundMuted} /> : null}
        </Pressable>
      ))}
      {preview.total > preview.entries.length ? <Text style={{ ...caption, marginTop: space.sm }}>{t("chat.file.listTruncated", { total: preview.total, shown: preview.entries.length })}</Text> : null}
    </View>
  );
}
