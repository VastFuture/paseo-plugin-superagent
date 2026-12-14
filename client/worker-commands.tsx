import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { HAIRLINE, Button, space, type Theme } from "./ui";
import { TYPE } from "../shared/design";
import { useT } from "./i18n";
import { superagentWorkerCommandsRpc } from "../shared/rpc";

export interface CommandWorker { id: string; title: string; workerAgentId: string }

/** Command rows are Pressable: native apps have no hover or mouse-only selection affordance. */
export function WorkerCommands({ hostId, threadId, workers, theme, onPick }: {
  hostId: string; threadId: string; workers: readonly CommandWorker[]; theme: Theme;
  onPick(worker: CommandWorker, command: string): void;
}) {
  const t = useT();
  const fetchCommands = useRpc(superagentWorkerCommandsRpc);
  const worker = workers[0];
  const query = useQuery({
    queryKey: ["superagent", "worker-commands", hostId, threadId, worker?.id],
    queryFn: () => fetchCommands({ threadId, ticketId: worker!.id, agentId: worker!.workerAgentId }),
    enabled: Boolean(worker), staleTime: 60_000, retry: 1,
  });
  if (!worker) return <View><Text style={{ color: theme.colors.foregroundMuted }}>{t("chat.commands.none")}</Text></View>;
  if (query.isPending || (!query.data && !query.isError)) return <View style={{ gap: space.sm }}><Loading /><Text style={{ color: theme.colors.foregroundMuted }}>{t("chat.commands.loading")}</Text></View>;
  if (query.isError) return <View style={{ gap: space.sm }}><Text style={{ color: theme.colors.foregroundMuted }}>{t("chat.commands.error", { error: String(query.error) })}</Text>
    <Button theme={theme} size="xs" variant="outline" label={t("chat.commands.retry")} onPress={() => void query.refetch()} /></View>;
  if (!query.data!.commands.length) return <View><Text style={{ color: theme.colors.foregroundMuted }}>{t("chat.commands.empty")}</Text></View>;
  return (
    <View style={{ gap: space.xs }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size }}>{t("chat.commands.target", { title: worker.title })}</Text>
      {query.data.commands.map((command) => (
        <Pressable key={command.name} accessibilityRole="button" accessibilityLabel={command.name}
          onPress={() => onPick(worker, command.name)}
          style={({ pressed }) => ({ flexDirection: "row", gap: space.sm, paddingHorizontal: space.md, paddingVertical: 8, borderRadius: space.sm,
            backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1, borderWidth: HAIRLINE, borderColor: theme.colors.border })}>
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground }}>/ {command.name}{command.argumentHint ? ` ${command.argumentHint}` : ""}</Text>
          {command.kind === "skill" ? <Text style={{ color: theme.colors.foregroundMuted }}>*</Text> : null}
        </Pressable>
      ))}
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size }}>{t("chat.commands.choose")}</Text>
    </View>
  );
}