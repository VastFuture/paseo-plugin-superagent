import type { Translate } from "./i18n";
import type { Decision, Ticket, Trigger } from "./model";

export type Tone = "default" | "success" | "danger" | "warning" | "muted";
export interface StatusLabel { label: string; tone: Tone }

export const ACTIVE_TICKET_STATUSES: readonly Ticket["status"][] = ["launching", "running"];
export const outcomeLabel = (outcome: Decision["outcome"], t: Translate) => t(`labels.outcome.${outcome}`);
export const ticketStatusLabel = (status: Ticket["status"], t: Translate) => t(`labels.ticketStatus.${status}`);
export const triggerKindLabel = (kind: Trigger["kind"], t: Translate) => t(`labels.triggerKind.${kind}`);

export function ticketStatusTone(status: Ticket["status"]): Tone {
  return status === "running" || status === "launching" ? "warning"
    : status === "completed" ? "success" : status === "failed" ? "danger" : "muted";
}

export function triggerSenderLabel(trigger: Pick<Trigger, "sender" | "origin">): string | null {
  const name = trigger.origin?.senderName?.trim();
  if (name) return name;
  const { sender } = trigger;
  if (sender === "user" || sender === "agent" || sender.startsWith("worker:")) return null;
  if (sender.startsWith("agent:")) return `Agent ${sender.slice(6, 14)}`;
  const colon = sender.indexOf(":");
  if (colon > 0 && ["feishu", "qq", "dingtalk", "wecom", "weixin"].includes(sender.slice(0, colon))) {
    return sender.slice(colon + 1);
  }
  return sender;
}

const latestBy = <T>(items: readonly T[], key: (item: T) => string) =>
  items.reduce<T | undefined>((best, item) => (!best || key(item) > key(best) ? item : best), undefined);

export function threadStatus(
  thread: { state: "active" | "closed"; pendingTriggers: number },
  tickets: readonly Pick<Ticket, "status" | "updatedAt" | "archivedAt">[],
  decisions: readonly Pick<Decision, "outcome" | "createdAt">[],
  t: Translate,
): StatusLabel {
  const visible = tickets.filter((k) => !k.archivedAt);
  if (thread.state === "closed") return { label: t("labels.threadStatus.closed"), tone: "muted" };
  if (visible.some((k) => ACTIVE_TICKET_STATUSES.includes(k.status))) return { label: t("labels.threadStatus.running"), tone: "warning" };
  if (thread.pendingTriggers > 0) return { label: t("labels.threadStatus.pendingEval"), tone: "warning" };
  const latestTicket = latestBy(visible, (k) => k.updatedAt);
  const latestDecision = latestBy(decisions, (d) => d.createdAt);
  if (latestDecision && (latestDecision.outcome === "unparsed" || latestDecision.outcome === "error")
    && (!latestTicket || latestDecision.createdAt > latestTicket.updatedAt)) {
    return { label: t("labels.threadStatus.evalFailed"), tone: "danger" };
  }
  if (latestTicket) return { label: ticketStatusLabel(latestTicket.status, t), tone: ticketStatusTone(latestTicket.status) };
  if (latestDecision?.outcome === "reply") return { label: t("labels.threadStatus.replied"), tone: "success" };
  if (latestDecision?.outcome === "ignore") return { label: t("labels.threadStatus.ignored"), tone: "muted" };
  if (latestDecision?.outcome === "stop") return { label: t("labels.threadStatus.stopped"), tone: "muted" };
  return { label: t("labels.threadStatus.idle"), tone: "muted" };
}

export function watchdogNoteLabel(note: string | null | undefined, t: Translate): string {
  if (!note) return t("labels.watchdogNote.allClear");
  const m = /reconciled (\d+)/.exec(note);
  return m ? t("labels.watchdogNote.reconciled", { count: Number(m[1]) }) : note;
}

export function patrolSummaryLabel(summary: string | null | undefined, t: Translate): string {
  if (!summary) return t("labels.patrolSummary.none");
  if (summary === "nothing to patrol") return t("labels.patrolSummary.nothingToPatrol");
  const parked = /^nothing to patrol: (\d+) parked waiting ticket/.exec(summary);
  if (parked) return t("labels.patrolSummary.parked", { count: Number(parked[1]) });
  if (summary.startsWith("skipped: the watchdog session is busy")) return t("labels.patrolSummary.busy");
  return summary;
}

type MonthNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
const pad2 = (n: number) => String(n).padStart(2, "0");

function monthDayLabel(date: Date, withYear: boolean, t: Translate): string {
  const month = t(`labels.time.months.m${(date.getMonth() + 1) as MonthNumber}`);
  const monthDay = t("labels.time.monthDay", { month, day: date.getDate() });
  return withYear ? t("labels.time.withYear", { date: monthDay, year: date.getFullYear() }) : monthDay;
}

export function relativeTime(iso: string | null | undefined, t: Translate, now = Date.now()): string {
  const time = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(time)) return "";
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 45) return t("labels.time.justNow");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("labels.time.minutesAgo", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("labels.time.hoursAgo", { count: hours });
  const days = Math.round(hours / 24);
  if (days < 7) return t("labels.time.daysAgo", { count: days });
  const date = new Date(time);
  return monthDayLabel(date, date.getFullYear() !== new Date(now).getFullYear(), t);
}

export function markdownPreview(text: string): string {
  return text
    .replace(/^```[^\n]*$/gm, "").replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/^\s{0,3}>\s?/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n").trim();
}

export function clockTime(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  return !d || Number.isNaN(d.getTime()) ? "" : `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function stampTime(iso: string | null | undefined, t: Translate, now = Date.now()): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()) return clock;
  return t("labels.time.withClock", { date: monthDayLabel(d, d.getFullYear() !== today.getFullYear(), t), clock });
}

export function fullStamp(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  return !d || Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${clockTime(iso)}`;
}
