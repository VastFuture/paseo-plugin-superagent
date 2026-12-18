import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import * as plugin from "@getpaseo/plugin";
import { defineTranslations } from "@getpaseo/plugin/client";
import * as zod from "zod";

const theme = { colors: { surface0: "#ffffff", surface1: "#fafafa", surface2: "#eeeeee", foreground: "#111111", foregroundMuted: "#666666", border: "#cccccc", accent: "#336699", statusDanger: "#cc3333" } };
const plain = (v) => JSON.parse(JSON.stringify(v));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

async function harness(entry, { save = async () => ({ ok: true }), rpc = save, query = {}, toast = {}, timers = false, snapshot, useQueryHook } = {}) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))], bundle: true, format: "cjs", platform: "neutral", target: "es2020", jsx: "automatic",
    external: ["react", "react/jsx-runtime", "react-native", "@getpaseo/*", "@tanstack/react-query", "zod"], write: false,
  });
  const hooks = [], effects = [], scheduled = new Map();
  let cursor = 0, nextTimer = 0;
  const useState = (initial) => {
    const i = cursor++;
    if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
    return [hooks[i], (update) => { hooks[i] = typeof update === "function" ? update(hooks[i]) : update; }];
  };
  const jsx = (type, props) => ({ type, props });
  const rpcs = new Map();
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0], useMemo: (fn) => fn(), useCallback: (fn) => fn,
      useEffect: (fn, deps) => { const i = cursor++, prev = hooks[i]; if (!prev || !deps || deps.some((v, n) => v !== prev[n])) effects.push(fn); hooks[i] = deps; }, useSyncExternalStore: (_sub, get) => get() },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Platform: { OS: "ios" }, View: "View", Text: "Text", Pressable: "Pressable", KeyboardAvoidingView: "KeyboardAvoidingView" },
    "@getpaseo/plugin": plugin,
    "@getpaseo/plugin/client": { defineTranslations, useTranslation: () => ({ locale: "en", t: (key) => key }),
      useRpc: (contract) => { if (!rpcs.has(contract)) rpcs.set(contract, (input) => rpc(input, contract)); return rpcs.get(contract); }, useActionScope() {}, useActionHandler() {}, useSubscription: () => ({ status: "live" }), usePaseo: () => ({}), useSettings: () => ({ status: "loading" }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView", Loading: "Loading", AgentChat: "AgentChat", Markdown: "Markdown", Modal: { Content: "Modal.Content" }, TextInput: "TextInput", useToast: () => ({ error() {}, show() {}, ...toast }) },
    "@tanstack/react-query": { useQuery: useQueryHook ?? (() => ({ data: snapshot })), useQueries: () => [], useQueryClient: () => ({ invalidateQueries() {}, ...query }) }, zod,
  };
  const sandbox = { module: { exports: {} }, require: (name) => { assert.ok(name in modules, name); return modules[name]; }, console,
    setTimeout: timers ? (fn) => { const id = ++nextTimer; scheduled.set(id, fn); return id; } : setTimeout,
    clearTimeout: timers ? (id) => scheduled.delete(id) : clearTimeout, setInterval, clearInterval };
  sandbox.exports = sandbox.module.exports;
  runInNewContext(result.outputFiles[0].text.replaceAll("get: () => from[key]", "value: from[key]"), sandbox);
  return { exports: sandbox.module.exports, render(fn) { cursor = 0; effects.length = 0; const tree = fn(); for (const effect of effects) effect(); return tree; },
    remount() { hooks.length = 0; },
    async flushTimers() { const tasks = [...scheduled.values()]; scheduled.clear(); tasks.forEach((fn) => fn()); await new Promise(setImmediate); } };
}

function nodes(tree, predicate) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((v) => nodes(v, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}
const button = (tree, label) => nodes(tree, (n) => n.props?.label === label || n.props?.accessibilityLabel === label)[0];
// The harness render pass stops at component boundaries; call function components in place so their controls are reachable.
const expand = (tree, call) => {
  if (Array.isArray(tree)) return tree.map((v) => expand(v, call));
  if (!tree || typeof tree !== "object") return tree;
  if (typeof tree.type === "function") return expand(call(tree.type, tree.props), call);
  return { ...tree, props: tree.props ? { ...tree.props, children: expand(tree.props.children, call) } : tree.props };
};
// Tab rows announce "<label>,<status>" for screen readers; match by the visible label prefix.
const tabLabel = (h, label) => nodes(h.render(), (n) => n.props?.label === label || n.props?.accessibilityLabel === label || n.props?.accessibilityLabel?.startsWith(`${label},`))[0];

test("resend shows a pending copy until the RPC settles and reports failure without deleting history", async () => {
  let response = deferred();
  const errors = [];
  const snapshot = { threads: [{ id: "a", title: "Task", state: "active", pendingTriggers: 0 }], tickets: [], decisions: [],
    triggers: [{ id: "old", threadId: "a", kind: "manual", sender: "user", text: "Original", status: "failed", receivedAt: "2026-12-13" }],
    engine: {}, chatTabs: { open: ["a"], last: "a", titles: {} } };
  const h = await harness("../client/chat-screen.tsx", { timers: true, snapshot, rpc: () => response.promise, toast: { error: (e) => errors.push(e) } });
  const render = () => h.render(() => h.exports.ChatScreen({ theme, host: { id: "resend-test" }, layout: { platform: "web", compact: false }, params: { threadId: "a" }, openSettings() {} }));
  const messages = () => nodes(render(), (n) => n.type?.name === "ChatMessages")[0];
  const sending = messages().props.onResend("old", "Original");
  assert.equal(messages().props.pendingText, "Original");
  response.resolve({ threadId: "a", triggerId: "new" });
  await sending;
  assert.equal(messages().props.pendingText, null);
  response = deferred();
  const failed = messages().props.onResend("old", "Original");
  response.reject(new Error("offline"));
  await failed;
  assert.equal(messages().props.entries[0].id, "old");
  assert.equal(errors.length, 1);
});

test("resend completion does not clear a concurrent normal send", async () => {
  const resendResponse = deferred(), sendResponse = deferred();
  let calls = 0;
  const snapshot = { threads: [{ id: "a", title: "Task", state: "active", pendingTriggers: 0 }], tickets: [], decisions: [],
    triggers: [{ id: "old", threadId: "a", kind: "manual", sender: "user", text: "Original", status: "failed", receivedAt: "2026-12-13" }],
    engine: {}, chatTabs: { open: ["a"], last: "a", titles: {} } };
  const h = await harness("../client/chat-screen.tsx", { snapshot, rpc: () => ++calls === 1 ? resendResponse.promise : sendResponse.promise });
  const render = () => h.render(() => h.exports.ChatScreen({ theme, host: { id: "concurrent-test" }, layout: { platform: "web", compact: false }, params: { threadId: "a" }, openSettings() {} }));
  const tree = () => render();
  const messages = () => nodes(tree(), (n) => n.type?.name === "ChatMessages")[0];
  const composer = () => nodes(tree(), (n) => n.type?.name === "ChatComposer")[0];
  const resend = messages().props.onResend("old", "Original");
  const send = composer().props.onSubmit("New instruction");
  resendResponse.resolve({ ok: true });
  await resend;
  assert.equal(messages().props.pendingText, "New instruction");
  sendResponse.resolve({ threadId: "a", triggerId: "new" });
  await send;
});

test("progress exposes pending decisions and opens a running Worker", async () => {
  const h = await harness("../client/chat-progress.tsx");
  let opened;
  const snapshot = { threads: [{ id: "a", title: "Task", state: "active", pendingTriggers: 2 }],
    tickets: [{ id: "k", threadId: "a", title: "Worker task", status: "running", workerAgentId: "worker", pendingRequests: [{ id: "p", kind: "tool" }] }],
    imDeliveries: [], engine: {} };
  const tree = h.render(() => h.exports.ChatProgress({ snapshot, threadId: "a", theme, onTasks() {}, onInspectWorker: (id) => { opened = id; } }));
  assert.ok(nodes(tree, (n) => n.props?.children === "2 queued").length);
  assert.ok(nodes(tree, (n) => n.props?.children === "1 decisions").length);
  button(tree, "1 running").props.onPress();
  assert.equal(opened, "worker");
  assert.equal(h.render(() => h.exports.ChatProgress({ snapshot, threadId: "missing", theme, onTasks() {} })), null);
});

test("reading history does not autoscroll and new records expose a jump-to-latest control", async () => {
  const h = await harness("../client/chat-messages.tsx");
  let entries = [{ kind: "reply", id: "one", at: "", text: "First" }];
  const render = () => h.render(() => h.exports.ChatMessages({ hostId: "scroll", threadId: "a", entries, tickets: [], pendingText: null, working: null, truncated: false, theme, metrics: { compact: false } }));
  const scroll = nodes(render(), (n) => n.type === "ScrollView")[0];
  let jumps = 0;
  scroll.props.ref.current = { scrollToEnd() { jumps++; } };
  scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 1000 }, contentSize: { height: 1500 }, layoutMeasurement: { height: 500 } } });
  scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 800 }, contentSize: { height: 1500 }, layoutMeasurement: { height: 500 } } });
  const beforeNewEntry = jumps;
  entries = [...entries, { kind: "reply", id: "two", at: "", text: "Second" }];
  render();
  scroll.props.onContentSizeChange();
  assert.equal(jumps, beforeNewEntry);
  button(render(), "1 new messages").props.onPress();
  assert.equal(jumps, 1);
  assert.equal(button(render(), "1 new messages"), undefined);
});

test("a failed send preserves both the original message and text typed during the request", async () => {
  const response = deferred();
  const h = await harness("../client/chat-composer.tsx");
  const sent = [];
  const render = () => h.render(() => h.exports.ChatComposer({ theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } }, hint: { icon: "Route", label: "Router" }, draftKey: "failure", disabledReason: null, onSubmit: (text) => { sent.push(text); return response.promise; } }));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  input().props.onChangeText("Original instruction");
  button(render(), "Send").props.onPress();
  input().props.onChangeText("Next instruction");
  response.resolve(false);
  await new Promise(setImmediate);
  assert.equal(input().props.value, "Next instruction");
  assert.ok(nodes(render(), (n) => n.props?.children === "Your message wasn't sent. It is preserved below.").length);
  assert.ok(nodes(render(), (n) => n.props?.children === "Original instruction").length);
  assert.deepEqual(sent, ["Original instruction"]);
  button(render(), "Restore to composer").props.onPress();
  assert.equal(input().props.value, "Next instruction");
  assert.ok(nodes(render(), (n) => n.props?.children === "Original instruction").length);
});

test("worker command selection pins its target and failed restore keeps that target", async () => {
  const response = deferred();
  // harness's useQuery mock hands `snapshot` to every query; here it is the command catalog.
  const h = await harness("../client/chat-composer.tsx", { snapshot: { commands: [{ name: "review", description: "Review changes", argumentHint: "[path]", kind: "command" }], error: null } });
  const sent = [];
  const workers = [{ id: "ticket-1", title: "API worker", workerAgentId: "agent-1" }];
  const render = () => expand(h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "command-test", threadId: "thread-1", commandWorkers: workers, hint: { icon: "Route", label: "Router" },
    draftKey: "worker-command", disabledReason: null,
    onSubmit: (text, workerCommand) => { sent.push([text, workerCommand]); return response.promise; },
  })), (fn, props) => fn(props));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  input().props.onChangeText("/");
  const command = () => button(render(), "review");
  assert.ok(command(), "command suggestion is missing");
  command().props.onPress();
  assert.equal(input().props.value, "/review ");
  button(render(), "Send").props.onPress();
  input().props.onChangeText("new text");
  response.resolve(false);
  await new Promise(setImmediate);
  button(render(), "Restore to composer").props.onPress();
  assert.deepEqual(JSON.stringify(sent), JSON.stringify([["/review", { ticketId: "ticket-1", agentId: "agent-1" }]]));
  assert.equal(input().props.value, "new text");
  button(render(), "Send").props.onPress();
});

test("slash suggestions filter as you type and accept with the keyboard", async () => {
  const h = await harness("../client/chat-composer.tsx", { snapshot: { commands: [
    { name: "goal", description: "Set a goal", kind: "command" },
    { name: "compact", description: "Compact session", kind: "command" },
    { name: "goal-skills", description: "Skill helper", kind: "skill" },
  ], error: null } });
  const workers = [{ id: "ticket-1", title: "API worker", workerAgentId: "agent-1" }];
  const render = () => expand(h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "slash-kbd", threadId: "thread-1", commandWorkers: workers, hint: { icon: "Route", label: "Router" },
    draftKey: "slash-kbd", disabledReason: null, onSubmit: async () => true,
  })), (fn, props) => fn(props));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  const key = (k) => input().props.onKeyPress({ nativeEvent: { key: k }, preventDefault() {} });
  input().props.onChangeText("/");
  assert.ok(button(render(), "goal"), "goal should be listed");
  assert.ok(button(render(), "compact"), "compact should be listed");
  input().props.onChangeText("/co");
  assert.equal(button(render(), "goal"), undefined, "non-matching commands are hidden");
  assert.ok(button(render(), "compact"), "matching command stays visible");
  input().props.onChangeText("/go");
  key("ArrowDown");
  key("Enter");
  assert.equal(input().props.value, "/goal-skills ");
  input().props.onChangeText("/goal-skills now");
  assert.equal(button(render(), "goal-skills"), undefined, "menu closes once arguments are typed");
  input().props.onChangeText("/go");
  assert.ok(button(render(), "goal"), "menu reopens while editing the command token");
  key("Escape");
  assert.equal(button(render(), "goal"), undefined, "Escape dismisses the menu");
  input().props.onChangeText("/com");
  key("Enter");
  assert.equal(input().props.value, "/compact ");
});

test("typing slash shows loading while the default Worker starts", async () => {
  const h = await harness("../client/chat-composer.tsx");
  const render = () => h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "slash-empty", threadId: "thread-empty", commandWorkers: [], hint: { icon: "Route", label: "Router" },
    draftKey: "slash-empty", disabledReason: null, onSubmit: async () => true,
  }));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  input().props.onChangeText("/");
  const tree = expand(render(), (type, props) => type(props));
  const text = nodes(tree, (n) => typeof n.props?.children === "string" && n.props.children.includes("Loading Worker commands"));
  assert.ok(text.length, "slash should show the Worker-starting state instead of a dead-end hint");
});

test("slash command selection uses the auto-started Worker target", async () => {
  const queryOptions = [];
  const rpcCalls = [];
  const catalog = { commands: [{ name: "review", description: "Review changes", argumentHint: "[path]", kind: "command" }], error: null, ticketId: "cmd-ticket", agentId: "cmd-agent", title: "Command Worker" };
  const h = await harness("../client/chat-composer.tsx", {
    rpc: async (input) => { rpcCalls.push(input); return catalog; },
    useQueryHook: (options) => {
      queryOptions.push(options);
      return options.enabled ? { data: catalog, isPending: false } : { data: undefined, isPending: false };
    },
  });
  const sent = [];
  const render = () => expand(h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "slash-auto", threadId: "thread-auto", commandWorkers: [], hint: { icon: "Route", label: "Router" },
    draftKey: "slash-auto", disabledReason: null,
    onSubmit: (text, workerCommand) => { sent.push([text, workerCommand]); return Promise.resolve(true); },
  })), (fn, props) => fn(props));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  input().props.onChangeText("/");
  const command = () => button(render(), "review");
  assert.ok(command(), "auto-started Worker command should be listed");
  const latest = queryOptions.at(-1);
  assert.equal(latest.enabled, true);
  await latest.queryFn();
  assert.deepEqual(JSON.parse(JSON.stringify(rpcCalls.at(-1))), { threadId: "thread-auto" });
  command().props.onPress();
  assert.equal(input().props.value, "/review ");
  button(render(), "Send").props.onPress();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [["/review", { ticketId: "cmd-ticket", agentId: "cmd-agent" }]]);
});

test("new conversation slash catalog is lazy and the selected command carries its prepared thread", async () => {
  const queries = [], sent = [];
  let loaded = false;
  const catalog = { threadId: "prepared-thread", ticketId: "prepared-ticket", agentId: "prepared-agent", title: "Worker", commands: [{ name: "review" }], error: null };
  const h = await harness("../client/chat-composer.tsx", {
    useQueryHook: (options) => { queries.push(options); loaded ||= options.enabled; return { data: loaded ? catalog : undefined, isPending: !loaded }; },
  });
  const render = () => expand(h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "new-slash", threadId: null, commandWorkers: [], hint: { icon: "Route", label: "Router" }, draftKey: "new-slash", disabledReason: null,
    onSubmit: async (...args) => { sent.push(args); return true; },
  })), (fn, props) => fn(props));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  input();
  assert.equal(queries.at(-1).enabled, false);
  input().props.onChangeText("/");
  assert.ok(nodes(render(), n => n.props?.children === "Direct to Worker · Worker").length);
  button(render(), "review").props.onPress();
  button(render(), "Send").props.onPress();
  await new Promise(setImmediate);
  assert.equal(sent[0][0], "/review");
  assert.equal(sent[0][1].agentId, "prepared-agent");
  assert.equal(sent[0][3], "prepared-thread");
});

test("new conversation command binding survives composer unmount and remount", async () => {
  const queries = [], sent = [];
  let catalog = { threadId: "original-thread", ticketId: "original-ticket", agentId: "original-agent", title: "Worker", commands: [{ name: "review" }], error: null };
  const h = await harness("../client/chat-composer.tsx", {
    useQueryHook: options => { queries.push(options); return { data: options.enabled ? catalog : undefined }; },
  });
  const render = () => expand(h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "remount", threadId: null, commandWorkers: [], hint: { icon: "Route", label: "Router" }, draftKey: "remount-new", disabledReason: null,
    onSubmit: async (...args) => { sent.push(args); return true; },
  })), (fn, props) => fn(props));
  const input = () => nodes(render(), n => n.type === "TextInput")[0];
  input().props.onChangeText("/");
  const originalKey = queries.at(-1).queryKey;
  button(render(), "review").props.onPress();
  h.remount(); catalog = undefined;
  assert.equal(input().props.value, "/review ");
  assert.deepEqual(queries.at(-1).queryKey, originalKey);
  button(render(), "Send").props.onPress();
  await new Promise(setImmediate);
  assert.deepEqual(plain(sent[0]), ["/review", { ticketId: "original-ticket", agentId: "original-agent" }, null, "original-thread"]);
});

test("prepared draft delivery uses its conversation without a late result stealing the selected tab", async () => {
  const response = deferred(), inputs = [];
  const snapshot = { threads: [], tickets: [], decisions: [], triggers: [], inferenceConfigured: true, engine: {}, chatTabs: { open: [], last: null, titles: {} } };
  const h = await harness("../client/chat-screen.tsx", { snapshot, rpc: (input) => { inputs.push(input); return response.promise; } });
  let params = {};
  const render = () => h.render(() => h.exports.ChatScreen({ theme, host: { id: "prepared-screen" }, layout: { platform: "web", compact: false }, params, openSettings() {} }));
  const composer = () => nodes(render(), (n) => n.type?.name === "ChatComposer")[0];
  render();
  const send = composer().props.onSubmit("/review", { ticketId: "kt", agentId: "ag" }, undefined, "prepared");
  assert.equal(inputs.at(-1).threadId, "prepared");
  params = { threadId: "other" };
  render(); render();
  response.resolve({ threadId: "prepared", triggerId: "trigger" });
  await send;
  assert.equal(composer().props.threadId, "other");
});

test("arrow keys recall sent message history and restore an empty draft", async () => {
  const h = await harness("../client/chat-composer.tsx");
  const sent = [];
  const render = () => h.render(() => h.exports.ChatComposer({
    theme, layout: { platform: "web", compact: false }, metrics: { bubble: { size: 15, lineHeight: 22 } },
    hostId: "history-test", threadId: "thread-h", commandWorkers: [], hint: { icon: "Route", label: "Router" },
    draftKey: "history", disabledReason: null,
    onSubmit: async (text) => { sent.push(text); return true; },
  }));
  const input = () => nodes(render(), (n) => n.type === "TextInput")[0];
  const key = (k) => input().props.onKeyPress({ nativeEvent: { key: k }, preventDefault() {} });
  input().props.onChangeText("first");
  key("Enter");
  await new Promise(setImmediate);
  input().props.onChangeText("second");
  key("Enter");
  await new Promise(setImmediate);
  assert.deepEqual(sent, ["first", "second"]);
  key("ArrowUp");
  assert.equal(input().props.value, "second");
  key("ArrowUp");
  assert.equal(input().props.value, "first");
  key("ArrowUp");
  assert.equal(input().props.value, "first");
  key("ArrowDown");
  assert.equal(input().props.value, "second");
  key("ArrowDown");
  assert.equal(input().props.value, "");
  input().props.onChangeText("draft");
  key("ArrowUp");
  assert.equal(input().props.value, "draft", "arrow up in a non-empty draft must leave the draft alone");
  input().props.onChangeText("");
  key("ArrowUp");
  assert.equal(input().props.value, "second");
  key("ArrowDown");
  assert.equal(input().props.value, "");
});

test("tab rename publishes only after durable success and preserves the old title on failure", async () => {
  let response = deferred();
  const calls = [];
  const h = await harness("../client/chat-tabs-store.ts", { timers: true, save: (tabs) => { calls.push(plain(tabs)); return response.promise; } });
  const initial = { open: ["a", "b"], last: "a", titles: { a: "Old" } };
  const render = () => h.render(() => h.exports.useChatTabs("rename", initial, true, false));
  render();
  let state = render();
  assert.equal(typeof state.rename, "function");
  const pending = state.rename("a", "  New  ");
  await new Promise(setImmediate);
  assert.equal(render().tabs.titles.a, "Old");
  response.resolve({ ok: true });
  await pending;
  assert.equal(render().tabs.titles.a, "New");
  assert.equal(calls[0].titles.a, "New");
  response = deferred();
  const failed = render().rename("a", "Lost");
  await new Promise(setImmediate);
  response.resolve({ ok: false, error: "disk full" });
  await assert.rejects(failed, /disk full/);
  assert.equal(render().tabs.titles.a, "New");
});

test("tab rename serializes with in-flight debounced saves and retains a concurrent tab selection", async () => {
  const first = deferred(), second = deferred();
  const calls = [];
  const h = await harness("../client/chat-tabs-store.ts", { timers: true, save: (tabs) => { calls.push(plain(tabs)); return calls.length === 1 ? first.promise : calls.length === 2 ? second.promise : Promise.resolve({ ok: true }); } });
  const initial = { open: ["a", "b"], last: "a", titles: { a: "Old" } };
  const render = () => h.render(() => h.exports.useChatTabs("race", initial, true, false));
  render();
  await h.flushTimers();
  const renaming = render().rename("a", "New");
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  first.resolve({ ok: true });
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  render().update((cur) => ({ ...cur, last: "b" }));
  second.resolve({ ok: true });
  await renaming;
  assert.equal(render().tabs.last, "b");
  assert.equal(render().tabs.titles.a, "New");
  await h.flushTimers();
  assert.equal(calls.at(-1).last, "b");
  assert.equal(calls.at(-1).titles.a, "New");
});

test("failed tab saves keep dirty state so a stale server snapshot cannot erase a local title", async () => {
  const h = await harness("../client/chat-tabs-store.ts", { timers: true, save: async () => ({ ok: false, error: "disk full" }) });
  const initial = { open: ["a"], last: "a", titles: { a: "Old" } };
  let saved = initial;
  const render = () => h.render(() => h.exports.useChatTabs("failed-save", saved, true, false));
  render();
  render().update((cur) => ({ ...cur, titles: { ...cur.titles, a: "New" } }));
  for (let i = 0; i < 6; i++) await h.flushTimers();
  saved = { ...initial, titles: { a: "Old" } };
  render();
  assert.equal(render().tabs.titles.a, "New");
});

test("tabs expose a touch and keyboard rename control and use the custom title", async () => {
  const h = await inlineTabHarness();
  const edit = button(h.render(), "Rename tab My title");
  assert.ok(edit, "rename action does not require hover or a context menu");
  edit.props.onPress();
  const input = h.input();
  assert.ok(input, "pencil opens an input inside the tab instead of a modal");
  assert.equal(input.props.value, "My title");
  assert.equal(input.props.autoFocus, true);
  assert.equal(input.props.selectTextOnFocus, true);
  assert.equal(input.props.maxLength, 80);
  assert.deepEqual(h.calls, []);
});

// Each component owns its hook slots; rendering Tab must not reuse ChatTabBar's refs.
async function inlineTabHarness({ onRename, compact = true, titles = { a: "My title" } } = {}) {
  const result = await build({ entryPoints: [fileURLToPath(new URL("../client/chat-tab-bar.tsx", import.meta.url))], bundle: true, format: "cjs", platform: "neutral", jsx: "automatic", external: ["react", "react/jsx-runtime", "react-native", "@getpaseo/*"], write: false });
  const owners = new Map();
  let hooks, cursor;
  const useState = (initial) => {
    const slots = hooks, i = cursor++;
    if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
    return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0], useEffect() {} },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Platform: { OS: "web" }, View: "View", Text: "Text", Pressable: "Pressable" },
    "@getpaseo/plugin": plugin,
    "@getpaseo/plugin/client": { defineTranslations, useTranslation: () => ({ locale: "en" }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView", TextInput: "TextInput" },
    zod,
  };
  const sandbox = { module: { exports: {} }, require: (name) => { assert.ok(name in modules, name); return modules[name]; } };
  sandbox.exports = sandbox.module.exports;
  runInNewContext(result.outputFiles[0].text, sandbox);
  const renderComponent = (fn, props) => {
    if (!owners.has(fn)) owners.set(fn, []);
    hooks = owners.get(fn); cursor = 0;
    return fn(props);
  };
  const calls = [];
  const props = { tabIds: ["a"], activeId: "a", titles, theme, compact, snapshot: { threads: [{ id: "a", title: "Automatic" }], tickets: [], engine: {} }, onSelect() {}, onClose() {}, onRename: (id, title) => { calls.push([id, title]); return onRename?.(id, title) ?? Promise.resolve(); } };
  const render = () => {
    const bar = renderComponent(sandbox.module.exports.ChatTabBar, props);
    const tab = nodes(bar, (n) => n.props?.id === "a")[0];
    return renderComponent(tab.type, tab.props);
  };
  return { calls, render, input: () => nodes(render(), (n) => n.type === "TextInput")[0], setTitles: (next) => { props.titles = next; } };
}

test("inline rename Enter and blur save once and publish only after success", async () => {
  const response = deferred();
  const h = await inlineTabHarness({ onRename: () => response.promise });
  button(h.render(), "Rename tab My title").props.onPress();
  h.input().props.onChangeText("New title");
  const input = h.input();
  input.props.onKeyPress({ nativeEvent: { key: "Enter" }, preventDefault() {} });
  input.props.onBlur();
  assert.deepEqual(h.calls, [["a", "New title"]]);
  assert.ok(h.input(), "pending save keeps the editor open");
  assert.equal(h.input().props.editable, false);
  h.setTitles({ a: "New title" });
  response.resolve();
  await new Promise(setImmediate);
  assert.equal(h.input(), undefined);
  assert.ok(tabLabel(h, "New title"));
});

test("inline rename blur saves an empty value to restore the automatic title", async () => {
  const h = await inlineTabHarness({ onRename: () => { h.setTitles({}); return Promise.resolve(); } });
  button(h.render(), "Rename tab My title").props.onPress();
  h.input().props.onChangeText("");
  h.input().props.onBlur();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls, [["a", ""]]);
  assert.ok(tabLabel(h, "Automatic"));
  button(h.render(), "Rename tab Automatic").props.onPress();
  assert.equal(h.input().props.value, "Automatic");
});

test("inline rename Escape and compact cancel suppress blur saves", async () => {
  for (const cancel of ["escape", "button"]) {
    const h = await inlineTabHarness();
    button(h.render(), "Rename tab My title").props.onPress();
    h.input().props.onChangeText("Discard");
    const input = h.input();
    if (cancel === "escape") input.props.onKeyPress({ nativeEvent: { key: "Escape" }, preventDefault() {} });
    else {
      const control = button(h.render(), "Cancel");
      assert.ok(control);
      control.props.onPressIn();
      input.props.onBlur();
      control.props.onPress();
    }
    input.props.onBlur();
    assert.deepEqual(h.calls, []);
    assert.equal(h.input(), undefined);
    assert.ok(tabLabel(h, "My title"));
  }
});

test("inline rename ignores IME Enter and compact confirmation saves once", async () => {
  const h = await inlineTabHarness();
  button(h.render(), "Rename tab My title").props.onPress();
  h.input().props.onChangeText("中文标题");
  for (const data of [{ key: "Enter", isComposing: true }, { key: "Enter", keyCode: 229 }]) {
    h.input().props.onKeyPress({ nativeEvent: data, preventDefault() {} });
  }
  assert.deepEqual(h.calls, []);
  const save = button(h.render(), "Save");
  assert.ok(save);
  save.props.onPressIn();
  h.input().props.onBlur();
  save.props.onPress();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls, [["a", "中文标题"]]);
});

test("inline rename keeps failed input for retry without publishing a new label", async () => {
  const h = await inlineTabHarness({ onRename: async () => { throw new Error("offline"); } });
  button(h.render(), "Rename tab My title").props.onPress();
  h.input().props.onChangeText("Keep this");
  h.input().props.onBlur();
  await new Promise(setImmediate);
  assert.equal(h.input().props.value, "Keep this");
  assert.notEqual(h.input().props.editable, false);
  assert.equal(button(h.render(), "Keep this"), undefined);
  button(h.render(), "Save").props.onPress();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls, [["a", "Keep this"], ["a", "Keep this"]]);
});

test("screen rename reports persistence errors and rethrows to keep inline editing open", async () => {
  const errors = [];
  const snapshot = { threads: [{ id: "a", title: "Task", state: "active", pendingTriggers: 0 }], tickets: [], decisions: [], triggers: [], engine: {}, chatTabs: { open: ["a"], last: "a", titles: { a: "Old" } } };
  const h = await harness("../client/chat-screen.tsx", { timers: true, snapshot, rpc: async () => ({ ok: false, error: "disk full" }), toast: { error: (message) => errors.push(message) } });
  const render = () => h.render(() => h.exports.ChatScreen({ theme, host: { id: "inline-screen" }, layout: { platform: "web", compact: true }, params: { threadId: "a" }, openSettings() {} }));
  render();
  const tabBar = nodes(render(), (n) => n.type?.name === "ChatTabBar")[0];
  await assert.rejects(async () => tabBar.props.onRename("a", "New"), /disk full/);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /disk full/);
  assert.equal(nodes(render(), (n) => n.type?.name === "ChatTabBar")[0].props.titles.a, "Old");
  assert.equal(button(render(), "Tab name"), undefined);
});
