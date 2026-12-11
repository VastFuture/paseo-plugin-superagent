import { imConversationKey } from "../shared/im-threads";
import { followsOf } from "../shared/execution";
import type { SuperagentState, Thread, Ticket, Trigger, TriggerOrigin } from "../shared/model";

export type ConversationRecords = Pick<SuperagentState, "threads" | "tickets" | "triggers" | "decisions">;

export function sameConversation(a: Thread | undefined, b: Thread | undefined): boolean {
  if (!a || !b) return false;
  if (a.id === b.id) return true;
  const key = a.imConversationKey;
  if (!key || key !== b.imConversationKey) return false;
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) && parts.length === 3 && parts.every((p) => typeof p === "string" && p.length > 0);
  } catch {
    return false;
  }
}

export const matchesConversation = (thread: Thread | undefined, origin: TriggerOrigin): boolean =>
  Boolean(thread && thread.imConversationKey === imConversationKey(origin));

export const ticketInConversation = (state: SuperagentState, ticket: Ticket, threadId: string): boolean =>
  sameConversation(state.threads.find((t) => t.id === ticket.threadId), state.threads.find((t) => t.id === threadId));

export const conversationFollows = (state: SuperagentState, ticket: Ticket): string[] =>
  followsOf(ticket).filter((id) => ticketInConversation(state, ticket, id));

export function conversationView(state: SuperagentState, threadId: string): ConversationRecords {
  const current = state.threads.find((t) => t.id === threadId);
  const threads = state.threads.filter((t) => sameConversation(current, t));
  const threadIds = new Set(threads.map((t) => t.id));
  const tickets = state.tickets.filter((k) => threadIds.has(k.threadId));
  const ticketIds = new Set(tickets.map((k) => k.id));
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const triggers: Trigger[] = [];
  for (const tr of state.triggers) {
    const thread = threadById.get(tr.threadId ?? "");
    if (!thread || (tr.origin && !matchesConversation(thread, tr.origin))) continue;
    const sourceTicket = tr.workerRequest?.ticketId
      ?? (tr.sender.startsWith("worker:") && (tr.kind === "report" || tr.kind === "engine") ? tr.sender.slice(7) : null);
    if (sourceTicket && !ticketIds.has(sourceTicket)) continue;
    triggers.push(tr);
  }
  return {
    threads,
    triggers,
    tickets: tickets.map((k) => ({ ...k, follows: followsOf(k).filter((id) => threadIds.has(id)) })),
    decisions: state.decisions.filter((d) => threadIds.has(d.threadId)
      && (!d.ticketId || ticketIds.has(d.ticketId)) && d.outcome !== "watchdog"),
  };
}
