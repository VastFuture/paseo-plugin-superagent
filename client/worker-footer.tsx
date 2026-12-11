import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  useAgent, useRpc,
  type PluginAgentPanelProps, type PluginChatFooterItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { SUBSCRIBED_STATUSES, TICKET_LABEL } from "../shared/model";
import { ticketStatusLabel, ticketStatusTone } from "../shared/labels";
import { superagentUnsubscribeRpc } from "../shared/rpc";
import { TYPE } from "../shared/design";
import { STATE_QUERY_KEY, useSuperagentState } from "./query";
import { SidebarContent, SidebarTabs, type SidebarTab } from "./chat-sidebar";
import { Button, cardSurface, space, StatusBadge } from "./ui";
import { useT } from "./i18n";

/** Paseo 0.20.3 addChatFooterItem: shows Superagent ticket context at the bottom of a Worker chat. */
export function WorkerChatFooter({ agentId, host, theme, openScreen }: PluginChatFooterItemProps) {
  const ticketId = useAgent(agentId, (a) => a.labels[TICKET_LABEL] ?? null);
  const t = useT();
  const query = useSuperagentState(host.id, { includeClosed: true, omitRecords: true }, Boolean(ticketId));
  const unsubscribe = useRpc(superagentUnsubscribeRpc);
  const qc = useQueryClient();
  const toast = useToast();
  if (!ticketId) return null;
  const ticket = query.data?.tickets.find((k) => k.id === ticketId);
  if (!ticket) return null;
  const subscribed = ticket.subscribed && SUBSCRIBED_STATUSES.includes(ticket.status);
  return (
    <View style={{ ...cardSurface(theme), marginTop: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
      <Icon name="Network" size={14} color={theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 120, color: theme.colors.foreground, fontSize: TYPE.label.size, lineHeight: TYPE.label.lineHeight, fontWeight: "500" }}>
        Superagent · {ticket.title}
      </Text>
      <StatusBadge theme={theme} label={ticketStatusLabel(ticket.status, t)} tone={ticketStatusTone(ticket.status)} />
      <Button theme={theme} size="xs" variant="outline" icon="MessagesSquare" label={t("sidebar.ticket.conversation")}
        onPress={() => openScreen({ screenId: "main", params: { threadId: ticket.threadId } })} />
      {subscribed ? (
        <Button theme={theme} size="xs" variant="ghost" label={t("sidebar.ticket.stopDirect")}
          onPress={() => void unsubscribe({ threadId: ticket.threadId, ticketId: ticket.id }).then((res) => {
            void qc.invalidateQueries({ queryKey: STATE_QUERY_KEY });
            if (res.ok) toast.show(t("sidebar.ticket.directStopped"), { variant: "success" });
            else toast.error(res.error ?? t("sidebar.actionFailed"));
          })} />
      ) : null}
    </View>
  );
}

/** Paseo 0.20.0 Explorer/Workspace agent panel with minWidth, tab.setTitle, and openScreen. */
export function SuperagentExplorerPanel({ host, theme, navigation, openScreen, tab, openSettings }: PluginAgentPanelProps & { openSettings(): void }) {
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("tasks");
  const query = useSuperagentState(host.id, { includeClosed: true, omitRecords: true });
  const running = (query.data?.tickets ?? []).filter((k) => k.status === "launching" || k.status === "running").length;
  const { setTitle } = tab;
  useEffect(() => { setTitle(running > 0 ? `Superagent (${running})` : null); }, [running, setTitle]);
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <SidebarTabs tab={sidebarTab} onTab={setSidebarTab} theme={theme} />
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
        <SidebarContent tab={sidebarTab} onTab={setSidebarTab} snapshot={query.data} threadId={null}
          onSelectThread={(threadId) => openScreen({ screenId: "main", params: threadId ? { threadId } : {} })}
          onThreadClosed={() => {}} theme={theme} hostId={host.id} navigation={navigation} openSettings={openSettings} />
      </ScrollView>
    </View>
  );
}
