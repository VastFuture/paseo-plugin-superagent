import type { PaseoApi } from "@getpaseo/client";
import { TERMINAL_TICKET_STATUSES, truncate, type SuperagentState, type WatchdogState } from "../shared/model";
import { bounded, type Deadline } from "./deadline";
import type { PatrolDigest, PatrolTicket } from "./watchdog";

export async function collectPatrolDigest(
  paseo: PaseoApi,
  state: SuperagentState,
  now: Date,
  run: Deadline,
  options: { intervalMin: number; maxActionAttempts: number; evalFailures: Map<string, number>; evalErrors: Map<string, number> },
): Promise<{ digest: PatrolDigest; seen: WatchdogState["seen"] }> {
  const previous = state.kv.watchdog?.seen ?? {};
  const seen: WatchdogState["seen"] = {};
  const minutes = (from: number) => Math.max(0, Math.round((now.getTime() - from) / 60_000));
  const unfinished = state.tickets.filter((k) => !TERMINAL_TICKET_STATUSES.includes(k.status))
    .sort((a, b) => Number(a.status === "waiting") - Number(b.status === "waiting") || a.createdAt.localeCompare(b.createdAt))
    .slice(0, 12);
  const tickets: PatrolTicket[] = [];

  for (const k of unfinished) {
    run.check();
    let sessionStatus: string | null = null, pendingPermissions = 0;
    let pendingRequests: readonly unknown[] = [];
    let latestSeq: number | null = null, latestAt: number | null = null, latestMessage: string | null = null;
    if (k.workerAgentId) {
      try {
        const ref = paseo.agents.ref(k.workerAgentId);
        const snap = await run.wait(() => bounded(() => ref.refresh(), "Patrol worker refresh"));
        sessionStatus = snap?.agent.status ?? null;
        pendingRequests = snap?.agent.pendingPermissions ?? [];
        pendingPermissions = pendingRequests.length;
        const timeline = await run.wait(() => bounded(() => ref.timeline.refetch({ direction: "tail", limit: 30 }), "Patrol worker timeline"));
        for (const e of timeline.entries) {
          const seq = (e as { seqEnd?: number }).seqEnd ?? e.seqStart;
          if (latestSeq === null || seq > latestSeq) latestSeq = seq;
          const at = Date.parse((e as { timestamp?: string }).timestamp ?? "");
          if (Number.isFinite(at) && (latestAt === null || at > latestAt)) latestAt = at;
        }
        const assistant = timeline.entries.filter((e) => e.item.type === "assistant_message").sort((a, b) => b.seqStart - a.seqStart)[0];
        if (assistant?.item.type === "assistant_message") latestMessage = assistant.item.text?.trim() || null;
      } catch (error) {
        run.check();
        console.error("[superagent] watchdog could not read worker", k.workerAgentId, error);
      }
    }
    const before = previous[k.id];
    if (latestSeq !== null) {
      seen[k.id] = { seq: latestSeq, at: !before || before.seq !== latestSeq ? new Date(latestAt ?? now.getTime()).toISOString() : before.at };
    }
    const thread = state.threads.find((t) => t.id === k.threadId);
    tickets.push({
      id: k.id, title: k.title, threadId: k.threadId, threadTitle: thread?.title ?? null, status: k.status,
      attempts: k.attempts, profile: k.profile ?? null, provider: k.provider ?? null, speculative: Boolean(k.speculative),
      runningMin: k.startedAt ? minutes(Date.parse(k.startedAt)) : null, lastError: k.lastError ?? null, mandate: k.mandate,
      sessionStatus, pendingPermissions, pendingRequests,
      newEntries: before && latestSeq !== null ? Math.max(0, latestSeq - before.seq) : null,
      quietMin: latestAt !== null ? minutes(latestAt) : seen[k.id] ? minutes(Date.parse(seen[k.id].at)) : null,
      latestMessage,
      parked: k.status === "waiting" && pendingPermissions === 0 && sessionStatus !== "running" && sessionStatus !== "initializing"
        && (latestSeq === null || before?.seq === latestSeq),
    });
  }

  return {
    digest: {
      at: now.toISOString(), intervalMin: options.intervalMin, tickets,
      health: healthLines(state, now, options), notes: [],
      ...(state.kv.watchdog?.lastRunAt ? { previousPatrol: {
        at: state.kv.watchdog.lastRunAt, summary: state.kv.watchdog.lastSummary ?? null, error: state.kv.watchdog.lastError ?? null,
      } } : {}),
      recentInterventions: state.decisions.filter((d) => d.outcome === "watchdog").slice(-6).reverse().map((d) => ({
        at: d.createdAt, ticketId: d.ticketId ?? null, threadId: d.threadId, note: d.rationale ?? "",
      })),
    },
    seen,
  };
}

function healthLines(
  state: SuperagentState,
  now: Date,
  { intervalMin, maxActionAttempts, evalFailures, evalErrors }: { intervalMin: number; maxActionAttempts: number; evalFailures: Map<string, number>; evalErrors: Map<string, number> },
): string[] {
  const lines: string[] = [];
  const ago = (iso: string) => Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  const label = (id: string) => {
    const th = state.threads.find((t) => t.id === id);
    return th ? `thread ${th.id} "${truncate(th.title, 60)}"` : `thread ${id}`;
  };
  for (const th of state.threads.filter((t) => t.state === "active")) {
    const pending = state.triggers.filter((t) => t.threadId === th.id && t.status === "pending");
    const unparsed = evalFailures.get(th.id) ?? th.evalRetry?.unparsed ?? 0;
    const errors = evalErrors.get(th.id) ?? th.evalRetry?.errors ?? 0;
    if (unparsed >= 3) lines.push(`${label(th.id)}: Router output unparsed ${unparsed} times in a row; automatic re-evaluation is paused (reeval resets it)`);
    if (errors >= 3) {
      const last = state.decisions.filter((d) => d.threadId === th.id && d.outcome === "error").at(-1);
      lines.push(`${label(th.id)}: ${errors} Router evaluation errors in a row${last?.rationale ? `; last: ${truncate(last.rationale, 200)}` : ""}`);
    }
    const oldest = pending.map((t) => t.receivedAt).sort()[0];
    if (oldest && ago(oldest) >= 10 && unparsed < 3 && errors < 3) {
      lines.push(`${label(th.id)}: ${pending.length} trigger(s) waiting for the Router for ${ago(oldest)} min`);
    }
  }
  const win = 2 * intervalMin;
  for (const d of state.imDeliveries.filter((x) => x.status === "failed" && ago(x.updatedAt) <= win)) {
    lines.push(`IM reply ${d.id} (${d.origin.channel}) failed ${ago(d.updatedAt)} min ago at part ${d.nextPart + 1}/${d.parts.length} on ${label(d.threadId)}`);
  }
  if (state.pendingActions.length) lines.push(`${state.pendingActions.length} Router action(s) still waiting to execute (max attempts ${maxActionAttempts})`);
  for (const k of state.tickets.filter((x) => x.status === "failed" && ago(x.updatedAt) <= win)) {
    lines.push(`ticket ${k.id} "${truncate(k.title, 60)}" failed ${ago(k.updatedAt)} min ago: ${truncate(k.lastError ?? "unknown error", 200)}`);
  }
  return lines;
}
