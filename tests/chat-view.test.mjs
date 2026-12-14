import assert from "node:assert/strict";
import test from "node:test";
import { filterThreads, threadWork, attentionItems } from "../shared/chat-view.ts";

const threads = [
  { id: "a", title: "Build", state: "active", summary: "Invoice export", pendingTriggers: 0 },
  { id: "b", title: "Closed", state: "closed", pendingTriggers: 0 },
  { id: "c", title: "Waiting", state: "active", pendingTriggers: 1 },
];
const snapshot = { threads, engine: {}, tickets: [
  { id: "k", threadId: "a", status: "running", workerAgentId: "worker", subscribed: true, follows: ["c"], pendingRequests: [{ id: "permission", kind: "tool" }] },
  { id: "bad", threadId: "a", status: "failed", pendingRequests: [] },
], imDeliveries: [{ id: "delivery", threadId: "b", status: "failed" }] };

test("thread search matches custom labels, summary and title without changing source order", () => {
  assert.deepEqual(filterThreads(snapshot, "  MONEY ", "all", { a: "Money" }).map((t) => t.id), ["a"]);
  assert.deepEqual(filterThreads(snapshot, "export", "all").map((t) => t.id), ["a"]);
  assert.deepEqual(filterThreads(snapshot, "closed", "all").map((t) => t.id), ["b"]);
  assert.equal(filterThreads(snapshot, "missing", "all").length, 0);
});

test("filters distinguish active work, actionable work, closed threads and idle threads", () => {
  assert.deepEqual(filterThreads(snapshot, "", "active").map((t) => t.id), ["a", "c"]);
  assert.deepEqual(filterThreads(snapshot, "", "attention").map((t) => t.id), ["a", "b", "c"]);
  assert.deepEqual(filterThreads(snapshot, "", "closed").map((t) => t.id), ["b"]);
  assert.deepEqual(filterThreads(snapshot, "", "all"), threads);
});

test("progress includes followed workers but excludes stale requests on terminal workers", () => {
  const work = threadWork(snapshot, "c");
  assert.equal(work.running.length, 1);
  assert.equal(work.requests, 1);
  assert.equal(work.pending, 1);
  assert.equal(work.evaluating, false);
  const terminal = { ...snapshot, tickets: snapshot.tickets.map((t) => ({ ...t, status: "completed" })) };
  assert.equal(threadWork(terminal, "a").requests, 0);
});

test("attention groups counts by thread and sends undelivered replies to the status panel", () => {
  assert.deepEqual(attentionItems(snapshot), [
    { threadId: "a", requests: 1, failed: 1, deliveries: 0 },
    { threadId: "b", requests: 0, failed: 0, deliveries: 1 },
    { threadId: "c", requests: 1, failed: 0, deliveries: 0 },
  ]);
  assert.deepEqual(attentionItems({ ...snapshot, tickets: [], imDeliveries: [] }), []);
});

test("archived tickets are hidden from progress and attention", () => {
  const archived = { ...snapshot, tickets: snapshot.tickets.map((t) => t.id === "bad" ? { ...t, archivedAt: "2026-01-01T00:00:00.000Z" } : t) };
  assert.equal(threadWork(archived, "a").failed, 0);
  assert.deepEqual(attentionItems(archived), [
    { threadId: "a", requests: 1, failed: 0, deliveries: 0 },
    { threadId: "b", requests: 0, failed: 0, deliveries: 1 },
    { threadId: "c", requests: 1, failed: 0, deliveries: 0 },
  ]);
});
