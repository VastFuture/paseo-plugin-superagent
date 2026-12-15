import type { PluginAgentPanelProps, PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ChatScreen } from "./client/chat-screen";
import type { SidebarTab } from "./client/chat-sidebar";
import {
  SuperagentExecutionSettingsScreen, SuperagentGeneralSettingsScreen, SuperagentImSettingsScreen,
  SuperagentModelSettingsScreen, SuperagentRuleSettingsScreen,
} from "./client/settings-screen";
import { superagentDispatchRpc } from "./shared/rpc";
import { useExecutionAgents, useSuperagentState } from "./client/query";
import { routerStatusMark, sidebarWorkerCounts } from "./shared/sidebar-status";
import { SidebarRouterMark, SidebarWorkerCounts } from "./client/sidebar-worker-counts";
import { SuperagentExplorerPanel } from "./client/worker-footer";
import { messages, useReportLocale } from "./client/i18n";

const SETTINGS_SCREEN_ID = "general";

function SuperagentSidebarItem({ currentScreen, openScreen, host, theme }: PluginSidebarItemProps) {
  useReportLocale(host.id);
  const query = useSuperagentState(host.id);
  const snapshot = query.data;
  const workerIds = (snapshot?.tickets ?? [])
    .filter((k) => ["launching", "running", "waiting", "completed"].includes(k.status))
    .map((k) => k.workerAgentId).filter((id): id is string => Boolean(id));
  const agents = useExecutionAgents(host.id, workerIds);
  const counts = snapshot && !query.isError && !workerIds.some((id) => agents[id]?.error)
    ? sidebarWorkerCounts(snapshot.tickets, Object.fromEntries(Object.entries(agents).map(([id, v]) => [id, v.agent]))) : null;
  const workersQuiet = counts !== null && counts.running === 0 && counts.done === 0;
  const routerMark = routerStatusMark(snapshot);
  return (
    <SidebarRow icon="Network" label="VastFuture Superagent"
      trailing={workersQuiet ? (routerMark ? <SidebarRouterMark mark={routerMark} theme={theme} /> : null)
        : counts && (counts.running > 0 || counts.done > 0) ? <SidebarWorkerCounts counts={counts} theme={theme} /> : null}
      active={Boolean(currentScreen && ["main", "history", "status"].includes(currentScreen.screenId))}
      onPress={() => openScreen({ screenId: "main" })} />
  );
}

export default function contribute(client: PluginClientContext) {
  const openSettings = () => client.openSettings(SETTINGS_SCREEN_ID);
  const openChat = (input: { threadId?: string; panel?: SidebarTab } = {}) =>
    client.openScreen({ screenId: "main", params: input.threadId ? { threadId: input.threadId } : { panel: input.panel ?? "threads" } });

  const MainScreen = (p: PluginScreenProps) => <ChatScreen {...p} openSettings={openSettings} />;
  const HistoryAlias = (p: PluginScreenProps) => <ChatScreen {...p} openSettings={openSettings} defaultPanel="threads" />;
  const StatusAlias = (p: PluginScreenProps) => <ChatScreen {...p} openSettings={openSettings} defaultPanel="status" />;
  const ExplorerPanel = (p: PluginAgentPanelProps) => <SuperagentExplorerPanel {...p} openSettings={openSettings} />;

  client.addScreen({ id: "main", title: "VastFuture Superagent", Component: MainScreen });
  client.addScreen({ id: "history", title: "VastFuture Superagent", Component: HistoryAlias });
  client.addScreen({ id: "status", title: "VastFuture Superagent", Component: StatusAlias });
  client.addSidebarHeaderItem({ id: "main", title: "VastFuture Superagent", Component: SuperagentSidebarItem });

  // Paseo 0.20.0 Explorer/Workspace panel. Worker ticket controls live in the inline Worker modal header,
  // not a chat-footer injection: the host footer could cover the last transcript line.
  client.addAgentPanel({ id: "monitor", title: "VastFuture Superagent", icon: "Network", locations: ["explorer", "workspace"], minWidth: 300, Component: ExplorerPanel });

  // Paseo 0.20.0 unified actions + customizable shortcuts + Command Center bindings.
  client.addAction({ id: "open", title: "VastFuture Superagent", icon: "Network", context: "global", run: () => openChat() });
  client.addAction({ id: "conversations", title: messages.message("host.commandConversations"), icon: "MessagesSquare", context: "global", run: () => openChat({ panel: "threads" }) });
  client.addAction({ id: "status", title: messages.message("host.commandStatus"), icon: "Activity", context: "global", run: () => openChat({ panel: "status" }) });
  client.addAction({ id: "settings", title: messages.message("host.commandSettings"), icon: "Settings", context: "global", run: ({ openSettings: open }) => open(SETTINGS_SCREEN_ID) });
  client.addAction({ id: "thread.new", title: messages.message("chat.tabs.new"), icon: "SquarePen", context: "global" });
  client.addAction({ id: "sidebar.toggle", title: messages.message("chat.sidebar.show"), icon: "PanelRight", context: "global" });

  client.addKeybinding({ action: "open", combo: "Mod+Shift+S" });
  client.addKeybinding({ action: "thread.new", combo: "Mod+Shift+N", when: { scope: "superagent" } });
  client.addKeybinding({ action: "sidebar.toggle", combo: "Mod+Shift+B", when: { scope: "superagent" } });

  client.addCommandCenterItem({ id: "open-history", action: "conversations", keywords: ["superagent", "history", "messages", "threads", "conversations", "历史", "消息", "线程", "对话"] });
  client.addCommandCenterItem({ id: "open-status", action: "status", keywords: ["superagent", "status", "watchdog", "状态", "看门狗"] });
  client.addCommandCenterItem({ id: "open-settings", action: "settings", keywords: ["superagent", "router", "worker", "settings", "设置"] });

  const settingsScreens = [
    { id: SETTINGS_SCREEN_ID, title: "settings.tabs.general", icon: "Settings", Component: SuperagentGeneralSettingsScreen },
    { id: "models", title: "settings.tabs.models", icon: "Cpu", Component: SuperagentModelSettingsScreen },
    { id: "rules", title: "settings.tabs.rules", icon: "ListChecks", Component: SuperagentRuleSettingsScreen },
    { id: "execution", title: "settings.tabs.execution", icon: "Timer", Component: SuperagentExecutionSettingsScreen },
    { id: "im", title: "settings.tabs.im", icon: "MessagesSquare", Component: SuperagentImSettingsScreen },
  ] as const;
  for (const s of settingsScreens) {
    client.addSettingsScreen({ id: s.id, title: messages.message(s.title), icon: s.icon, Component: s.Component });
  }

  client.addSlashCommand({
    name: "superagent",
    description: messages.message("host.slashDescription"),
    argumentHint: "<task>",
    context: "agent",
    async onSubmit({ args, agent, rpc }) {
      const task = args.trim();
      if (!task) return;
      await rpc(superagentDispatchRpc, { title: task.split("\n")[0].slice(0, 120), task, sender: `agent:${agent.id}`, replyToAgentId: agent.id });
    },
  });

  return () => {};
}
