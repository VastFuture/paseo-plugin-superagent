import type { PaseoApi } from "@getpaseo/client";
import { followsOf } from "../shared/execution";
import { TERMINAL_TICKET_STATUSES, truncate, type Ticket } from "../shared/model";
import type { ConversationRecords } from "./conversation";

const RECALL_REPORT_CHARS = 20_000;
const SEARCH_HITS_LIMIT = 20;
const SEARCH_EXCERPT_CHARS = 160;

export async function readRecord(state: ConversationRecords, id: string, paseo: PaseoApi | null): Promise<string | null> {
  const trimmed = id.trim();
  const threadLabel = (threadId: string | null | undefined) => {
    if (!threadId) return "(no thread)";
    const th = state.threads.find((t) => t.id === threadId);
    return th ? `thread ${th.id} "${th.title}" (${th.state})` : `thread ${threadId} (pruned)`;
  };
  if (trimmed.startsWith("trg_")) {
    const tr = state.triggers.find((t) => t.id === trimmed);
    if (!tr) return null;
    const q = tr.quote;
    return [
      `# trigger ${tr.id}`,
      `thread: ${threadLabel(tr.threadId)}`,
      `kind: ${tr.kind}  status: ${tr.status}  sender: ${tr.sender}`,
      `receivedAt: ${tr.receivedAt}${tr.context ? "  (context-only)" : ""}`,
      tr.note ? `note: ${tr.note}` : null,
      q ? `quoting: ${q.triggerId ?? (q.text ? "an earlier Router reply" : `platform message ${q.messageId ?? "?"}`)}${q.text ? ` — "${truncate(q.text, 300)}"` : ""}` : null,
      "", tr.text,
    ].filter((l) => l !== null).join("\n");
  }
  if (trimmed.startsWith("tkt_")) {
    const k = state.tickets.find((t) => t.id === trimmed);
    if (!k) return null;
    return [
      `# ticket ${k.id}`, `title: ${k.title}`, `thread: ${threadLabel(k.threadId)}`,
      `status: ${k.status}  subscribed: ${k.subscribed}  attempts: ${k.attempts}${k.speculative ? "  speculative" : ""}`,
      ...followsOf(k).map((tid) => `also follows: ${threadLabel(tid)}`),
      `profile: ${k.profile ?? "(default)"}  provider: ${k.provider ?? "(unresolved)"}`,
      k.branchName ? `branch: ${k.branchName}` : null,
      `workerAgent: ${k.workerAgentId ?? "(none)"}`,
      k.startedAt ? `startedAt: ${k.startedAt}` : null,
      k.lastError ? `lastError: ${k.lastError}` : null,
      k.pendingRequests?.length ? `\n## Pending Worker requests\n${JSON.stringify(k.pendingRequests, null, 2)}` : null,
      "", "## mandate", k.mandate,
      k.report ? `\n## report (final worker message)\n${truncate(k.report, RECALL_REPORT_CHARS)}` : null,
      await recentWorkerMessages(k, paseo),
    ].filter((l) => l !== null).join("\n");
  }
  if (trimmed.startsWith("thr_")) {
    const th = state.threads.find((t) => t.id === trimmed);
    if (!th) return null;
    const tickets = state.tickets.filter((k) => k.threadId === th.id);
    const followers = state.tickets.filter((k) => k.threadId !== th.id && followsOf(k).includes(th.id));
    const triggers = state.triggers.filter((t) => t.threadId === th.id).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    const decisions = state.decisions.filter((d) => d.threadId === th.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return [
      `# thread ${th.id}`, `title: ${th.title}`, `state: ${th.state}  createdAt: ${th.createdAt}  updatedAt: ${th.updatedAt}`,
      th.imDay ? `IM day: ${th.imDay} (Asia/Shanghai); conversation: ${th.imConversationKey}` : null,
      th.routerMemory?.length ? `thread memory:\n${JSON.stringify(th.routerMemory)}` : null,
      th.summary ? `summary: ${th.summary}` : null,
      th.latestResult ? `latestResult (${th.latestResult.kind}, ${th.latestResult.createdAt}):\n${truncate(th.latestResult.text, 8000)}` : null,
      "", `## tickets (${tickets.length})`,
      ...tickets.map((k) => `- [${k.id}] "${k.title}" status=${k.status} subscribed=${k.subscribed}${k.speculative ? " speculative" : ""}`),
      ...(followers.length ? ["", `## tickets of other threads following this one (${followers.length})`,
        ...followers.map((k) => `- [${k.id}] "${k.title}" status=${k.status} home-thread=${k.threadId}`)] : []),
      ...(triggers.length ? ["", `## recent messages (${Math.min(10, triggers.length)} of ${triggers.length}, oldest first)`,
        ...triggers.slice(-10).map((tr) => `- [${tr.id} ${tr.kind} ${tr.status}] ${tr.sender}: ${truncate(tr.text.replace(/\s+/g, " "), 100)}`)] : []),
      ...(decisions.length ? ["", `## recent router decisions (${Math.min(5, decisions.length)} of ${decisions.length})`,
        ...decisions.slice(-5).map((d) => {
          const detail = d.reply ?? d.rationale;
          return `- [${d.id} ${d.outcome}]${d.ticketId ? ` ${d.ticketId}` : ""}${detail ? ` ${truncate(detail.replace(/\s+/g, " "), 100)}` : ""}`;
        })] : []),
    ].filter((l) => l !== null).join("\n");
  }
  if (trimmed.startsWith("dec_")) {
    const d = state.decisions.find((x) => x.id === trimmed);
    if (!d) return null;
    return [
      `# decision ${d.id}`, `thread: ${threadLabel(d.threadId)}`, `outcome: ${d.outcome}  createdAt: ${d.createdAt}`,
      d.ticketId ? `ticketId: ${d.ticketId}` : null,
      d.reply ? `reply: ${d.reply}` : null,
      d.rationale ? `rationale: ${d.rationale}` : null,
      d.raw ? `raw (truncated router reply):\n${d.raw}` : null,
      `triggerIds: ${d.triggerIds.join(", ") || "(none)"}`,
    ].filter((l) => l !== null).join("\n");
  }
  return null;
}

async function recentWorkerMessages(ticket: Ticket, paseo: PaseoApi | null): Promise<string | null> {
  if (!ticket.workerAgentId || !paseo) return null;
  try {
    const payload = await paseo.agents.ref(ticket.workerAgentId).timeline.refetch({ direction: "tail", limit: 40 });
    const msgs = payload.entries.filter((e) => e.item.type === "assistant_message").sort((a, b) => a.seqStart - b.seqStart)
      .map((e) => (e.item.type === "assistant_message" ? e.item.text?.trim() ?? "" : "")).filter(Boolean).slice(-3);
    return msgs.length ? ["", "## recent worker messages (session tail, oldest first)", ...msgs.map((s) => `- ${truncate(s.replace(/\s+/g, " "), 600)}`)].join("\n") : null;
  } catch {
    return null;
  }
}

export function searchRecords(state: ConversationRecords, query: string, ownThreadId: string | null): string {
  const own = ownThreadId ? state.threads.find((t) => t.id === ownThreadId) ?? null : null;
  const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  if (!terms.length) return "No usable keywords — pass one or more words that must appear in the record.";
  const matches = (...fields: (string | null | undefined)[]) => {
    const text = fields.filter((f): f is string => Boolean(f)).join("\n").toLowerCase();
    return terms.every((term) => text.includes(term));
  };
  const excerpt = (...fields: (string | null | undefined)[]) => {
    const present = fields.filter((f): f is string => Boolean(f));
    let src = present[0] ?? "", earliest = -1;
    for (const f of present) {
      const lower = f.toLowerCase();
      for (const term of terms) {
        const at = lower.indexOf(term);
        if (at >= 0 && (earliest === -1 || at < earliest)) { earliest = at; src = f; }
      }
    }
    const start = earliest > 0 ? Math.max(0, earliest - 60) : 0;
    return truncate((start > 0 ? "…" : "") + src.slice(start), SEARCH_EXCERPT_CHARS);
  };
  const hits: { at: string; line: string }[] = [];
  for (const tr of state.triggers) {
    if ((own && tr.threadId === own.id && tr.status === "pending") || !matches(tr.text, tr.note)) continue;
    hits.push({ at: tr.receivedAt, line: `- [${tr.id} trigger ${tr.kind} ${tr.status}] thread=${tr.threadId ?? "unknown"} ${tr.sender}: ${excerpt(tr.text, tr.note)}` });
  }
  for (const k of state.tickets) {
    if (!matches(k.title, k.mandate, k.report, k.lastError)) continue;
    hits.push({ at: k.updatedAt, line: `- [${k.id} ticket ${k.status}] thread=${k.threadId} "${k.title}": ${excerpt(k.report, k.mandate, k.lastError, k.title)}` });
  }
  for (const th of state.threads) {
    if (th === own || !matches(th.title, th.summary, th.imDay, th.imConversationKey)) continue;
    hits.push({ at: th.updatedAt, line: `- [${th.id} thread ${th.state}]${th.imDay ? ` day=${th.imDay}` : ""} "${th.title}": ${excerpt(th.summary, th.title)}` });
  }
  for (const d of state.decisions) {
    if (!matches(d.reply, d.rationale)) continue;
    hits.push({ at: d.createdAt, line: `- [${d.id} decision ${d.outcome}] thread=${d.threadId} ${excerpt(d.reply, d.rationale)}` });
  }
  hits.sort((a, b) => b.at.localeCompare(a.at));
  if (!hits.length) {
    return `No records match all of: ${terms.join(" ")} in the available records. Rephrasing rarely finds one: retry at most once with a single distinctive keyword, otherwise treat the request as new and decide from the prompt.`;
  }
  return [
    `# Search results for [${terms.join(" ")}] — ${hits.length} match(es), newest first (up to ${SEARCH_HITS_LIMIT} shown)`,
    ...hits.slice(0, SEARCH_HITS_LIMIT).map((h) => h.line),
    "", "Read any record in full with superagent_read <id>.",
  ].join("\n");
}

export function listThreads(state: ConversationRecords): string {
  const activeSorted = state.threads.filter((t) => t.state === "active").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const active = activeSorted.slice(0, 10);
  if (!active.length) return "No active threads.";
  const lines = ["# Active threads (newest first, up to 10)"];
  for (const th of active) {
    const pending = state.triggers.filter((t) => t.threadId === th.id && t.status === "pending").length;
    lines.push(`- thread ${th.id} "${th.title}"${th.imDay ? ` day=${th.imDay}` : ""}${pending > 0 ? ` pendingTriggers=${pending}` : ""}`);
    if (th.summary) lines.push(`  summary: ${truncate(th.summary, 200)}`);
    const unfinished = state.tickets.filter((k) => k.threadId === th.id && !TERMINAL_TICKET_STATUSES.includes(k.status));
    for (const k of unfinished.slice(0, 8)) lines.push(`  - [${k.id}] "${k.title}" status=${k.status} subscribed=${k.subscribed}`);
    if (unfinished.length > 8) lines.push(`  (+${unfinished.length - 8} more unfinished tickets not shown)`);
  }
  if (activeSorted.length > active.length) {
    lines.push(`(${activeSorted.length - active.length} more active threads not shown — find them by a topic keyword with superagent_search)`);
  }
  lines.push("", "Find records by keyword with superagent_search; recall any record in full with superagent_read <id>.");
  return lines.join("\n");
}
