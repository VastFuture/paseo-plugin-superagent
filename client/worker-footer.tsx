import { useEffect, useState } from "react";
import { View } from "react-native";
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useSuperagentState } from "./query";
import { SidebarContent, SidebarTabs, type SidebarTab } from "./chat-sidebar";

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
