import { Text, View } from "react-native";
import { routerStatusLabel, type RouterStatusMark } from "../shared/sidebar-status";
import { agentStatusColors, fontSize, RunningStatusRing, space, statusMarkSize, type Theme } from "./ui";
import { useT } from "./i18n";

const STATUS_BOX = 14;
const DONE_DOT = 6 * (statusMarkSize(STATUS_BOX) / 12);
const Dot = ({ color }: { color: string }) => (
  <View style={{ width: STATUS_BOX, height: STATUS_BOX, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    <View style={{ width: DONE_DOT, height: DONE_DOT, borderRadius: DONE_DOT / 2, backgroundColor: color }} />
  </View>
);

export function SidebarWorkerCounts({ counts, theme }: { counts: { running: number; done: number }; theme: Theme }) {
  const t = useT(), colors = agentStatusColors(theme);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
      {(["running", "done"] as const).filter((k) => counts[k] > 0).map((kind) => (
        <View key={kind} testID={`superagent-workers-${kind}`} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
          accessibilityLabel={t(kind === "running" ? "sidebar.workers.runningA11y" : "sidebar.workers.doneA11y", { value: counts[kind] })}>
          {kind === "running" ? <RunningStatusRing color={colors.running} size={STATUS_BOX} /> : <Dot color={colors.success} />}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSize.sm }}>{counts[kind]}</Text>
        </View>
      ))}
    </View>
  );
}

export function SidebarRouterMark({ mark, theme }: { mark: RouterStatusMark; theme: Theme }) {
  const t = useT(), colors = agentStatusColors(theme);
  return (
    <View testID="superagent-router-mark" style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
      accessibilityLabel={`${t("sidebar.workers.routerA11y", { status: routerStatusLabel(mark.kind, t) })}${mark.count > 1 ? ` ×${mark.count}` : ""}`}>
      {mark.kind === "running" ? <RunningStatusRing color={colors.running} size={STATUS_BOX} /> : <Dot color={colors.danger} />}
      {mark.count > 1 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSize.sm }}>{mark.count}</Text> : null}
    </View>
  );
}
