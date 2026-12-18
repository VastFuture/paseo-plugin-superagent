import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { Button, chatTokens, HAIRLINE, radius, space, type Theme } from "./ui";
import { TYPE } from "../shared/design";
import type { ProviderCommand } from "../shared/model";
import { superagentWorkerCommandsRpc } from "../shared/rpc";
import { useT } from "./i18n";

export interface CommandWorker { id: string; title: string; workerAgentId: string }

/** Commands from a Worker's live session, filtered by what the user typed after `/`. */
export function filterCommands(commands: readonly ProviderCommand[], filter: string): ProviderCommand[] {
  const query = filter.trim().toLowerCase();
  if (!query) return [...commands];
  const matches = commands.filter((command) => command.name.toLowerCase().includes(query));
  return matches.sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)));
}

export function useWorkerCommands(hostId: string, threadId: string | null, worker: CommandWorker | undefined, enabled: boolean, threadKey: string) {
  const fetchCommands = useRpc(superagentWorkerCommandsRpc);
  return useQuery({
    queryKey: ["superagent", "worker-commands", hostId, threadId ?? threadKey, worker?.id, worker?.workerAgentId],
    queryFn: () => fetchCommands({ ...(threadId ? { threadId } : { threadKey }), ...(worker ? { ticketId: worker.id, agentId: worker.workerAgentId } : {}) }),
    enabled, staleTime: 60_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
}

/** Compact completion popover anchored above the composer; rows are Pressable for keyboard/touch/native parity. */
export function WorkerCommands({ worker, visible, filter, activeIndex, loading, error, theme, onPick, onRetry, onHover }: {
  worker?: CommandWorker; visible: readonly ProviderCommand[]; filter: string; activeIndex: number;
  loading: boolean; error: string | null; theme: Theme;
  onPick(worker: CommandWorker, command: string): void; onRetry(): void; onHover?(index: number): void;
}) {
  const t = useT();
  const muted = theme.colors.foregroundMuted;
  const tokens = chatTokens(theme);
  const hint = (text: string) => <Text numberOfLines={2} style={{ paddingHorizontal: space.md, paddingVertical: space.sm, color: muted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{text}</Text>;
  const body = () => {
    if (loading) return <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm }}><Loading /><Text style={{ color: muted, fontSize: TYPE.caption.size }}>{t("chat.commands.loading")}</Text></View>;
    if (error) return (
      <View style={{ gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm }}>
        <Text style={{ color: muted, fontSize: TYPE.caption.size }}>{t("chat.commands.error", { error })}</Text>
        <Button theme={theme} size="xs" variant="outline" label={t("chat.commands.retry")} onPress={onRetry} />
      </View>
    );
    if (!worker) return hint(t("chat.commands.none"));
    if (!visible.length) return hint(filter.trim() ? t("chat.commands.noMatch") : t("chat.commands.empty"));
    return (
      <ScrollView style={{ maxHeight: 240 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator>
        {visible.map((command, index) => {
          const active = index === activeIndex;
          return (
            <Pressable key={command.name} accessibilityRole="button" accessibilityLabel={command.name}
              onPress={() => onPick(worker, command.name)} onPointerEnter={() => onHover?.(index)}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingVertical: 7,
                backgroundColor: active ? tokens.pressed : pressed ? theme.colors.surface2 : "transparent" })}>
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text numberOfLines={1} style={{ flexShrink: 0, color: theme.colors.foreground, fontSize: TYPE.label.size, lineHeight: TYPE.label.lineHeight, fontWeight: active ? "600" : "500" }}>
                    /{command.name}
                  </Text>
                  {command.argumentHint ? <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: TYPE.caption.size }}>{command.argumentHint}</Text> : null}
                  {command.kind === "skill" ? <Text style={{ color: muted, fontSize: 10 }}>{t("chat.commands.skill")}</Text> : null}
                </View>
                {command.description ? <Text numberOfLines={1} style={{ color: muted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{command.description}</Text> : null}
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    );
  };
  return (
    <View style={{ position: "absolute", left: 0, right: 0, bottom: "100%", marginBottom: 6, maxHeight: 300, zIndex: 20,
      backgroundColor: theme.colors.surface1, borderRadius: radius.block, borderWidth: HAIRLINE, borderColor: theme.colors.border, overflow: "hidden", ...tokens.card.shadow }}>
      {worker ? <Text numberOfLines={1} style={{ paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: 4, color: muted, fontSize: TYPE.caption.size }}>{t("chat.commands.target", { title: worker.title })}</Text> : null}
      {body()}
      {worker && !error && !loading && visible.length ? <Text numberOfLines={1} style={{ paddingHorizontal: space.md, paddingVertical: 5, borderTopWidth: HAIRLINE, borderTopColor: theme.colors.border, color: muted, fontSize: TYPE.caption.size }}>{t("chat.commands.keys")}</Text> : null}
    </View>
  );
}
