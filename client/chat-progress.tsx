import { Pressable, Text, View } from "react-native";
import type { SuperagentSnapshot } from "../shared/model";
import { threadWork } from "../shared/chat-view";
import { TYPE } from "../shared/design";
import { chatTokens, space, type Theme } from "./ui";
import { useT } from "./i18n";

export function ChatProgress({ snapshot, threadId, theme, onTasks, onInspectWorker }: {
  snapshot?: SuperagentSnapshot; threadId: string | null; theme: Theme; onTasks(): void; onInspectWorker?(agentId: string, title: string): void;
}) {
  const t = useT();
  if (!snapshot || !threadId || !snapshot.threads.some((thread) => thread.id === threadId)) return null;
  const work = threadWork(snapshot, threadId);
  const tokens = chatTokens(theme);
  const items = [
    work.evaluating ? { label: t("sidebar.workbench.evaluating"), icon: "Route", onPress: onTasks } : null,
    work.running.length ? { label: t("sidebar.workbench.running", { count: work.running.length }), icon: "Play", onPress: () => {
      const ticket = work.running.find((item) => item.workerAgentId);
      if (ticket?.workerAgentId && onInspectWorker) onInspectWorker(ticket.workerAgentId, ticket.title);
      else onTasks();
    } } : null,
    work.pending ? { label: t("sidebar.workbench.pending", { count: work.pending }), icon: "Clock3", onPress: onTasks } : null,
    work.requests ? { label: t("sidebar.workbench.requests", { count: work.requests }), icon: "ShieldAlert", onPress: onTasks } : null,
  ].filter((item): item is { label: string; icon: string; onPress(): void } => Boolean(item));
  return <View accessibilityRole="summary" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs, paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
    {!items.length ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size }}>{t("sidebar.workbench.ready")}</Text> : items.map((item) => <Pressable key={item.label} accessibilityRole="button" accessibilityLabel={item.label} onPress={item.onPress}
      style={{ paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: 999, backgroundColor: tokens.pressed }}><Text style={{ color: theme.colors.foreground, fontSize: TYPE.caption.size }}>{item.label}</Text></Pressable>)}
  </View>;
}
