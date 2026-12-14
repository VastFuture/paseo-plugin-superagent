import type { SuperagentSnapshot } from "./model";
import { followsOf } from "./execution";
import { pendingWorkerRequests } from "./chat";
import { ACTIVE_TICKET_STATUSES } from "./labels";

export type ThreadFilter = "all" | "active" | "attention" | "closed";

export function threadWork(snapshot: SuperagentSnapshot, threadId: string) {
  const thread = snapshot.threads.find((t) => t.id === threadId);
  const tickets = snapshot.tickets.filter((k) => !k.archivedAt && (k.threadId === threadId || followsOf(k).includes(threadId)));
  return {
    running: tickets.filter((k) => ACTIVE_TICKET_STATUSES.includes(k.status)),
    requests: pendingWorkerRequests(tickets).length,
    failed: tickets.filter((k) => k.status === "failed").length,
    deliveries: snapshot.imDeliveries.filter((d) => d.threadId === threadId && d.status !== "sent").length,
    pending: thread?.pendingTriggers ?? 0,
    evaluating: snapshot.engine.currentEvalThreadId === threadId,
  };
}

export function attentionItems(snapshot: SuperagentSnapshot) {
  return snapshot.threads.map((thread) => {
    const { requests, failed, deliveries } = threadWork(snapshot, thread.id);
    return { threadId: thread.id, requests, failed, deliveries };
  }).filter((item) => item.requests + item.failed + item.deliveries > 0);
}

export function filterThreads(snapshot: SuperagentSnapshot, query: string, filter: ThreadFilter, titles: Readonly<Record<string, string>> = {}) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return snapshot.threads.filter((thread) => {
    const text = [thread.title, titles[thread.id], thread.summary, thread.latestResult?.text].filter(Boolean).join(" ").toLocaleLowerCase();
    if (!words.every((word) => text.includes(word))) return false;
    if (filter === "closed") return thread.state === "closed";
    if (filter === "all") return true;
    const work = threadWork(snapshot, thread.id);
    if (filter === "attention") return work.requests + work.failed + work.deliveries > 0;
    return thread.state !== "closed" && (work.running.length > 0 || work.pending > 0 || work.evaluating);
  });
}
