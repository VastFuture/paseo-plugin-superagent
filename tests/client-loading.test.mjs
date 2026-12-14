import assert from "node:assert/strict";
import test, { before } from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import * as plugin from "@getpaseo/plugin";
import { defineTranslations } from "@getpaseo/plugin/client";
import * as zod from "zod";

async function compile(entry) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true, format: "cjs", platform: "neutral", target: "es2020", jsx: "automatic",
    external: ["react", "react/jsx-runtime", "react-native", "@getpaseo/*", "@tanstack/react-query", "zod"],
    write: false,
  });
  return result.outputFiles[0].text.replaceAll("get: () => from[key]", "value: from[key]");
}

let clientBundle, webBundle, queryBundle, requestCardBundle, chatMessagesBundle;
before(async () => {
  [clientBundle, webBundle, queryBundle, requestCardBundle, chatMessagesBundle] = await Promise.all([
    compile("../index.client.tsx"),
    compile("../client/web.ts"),
    compile("../client/query.ts"),
    compile("../client/worker-request-card.tsx"),
    compile("../client/chat-messages.tsx"),
  ]);
});

function load(code, platform, { storage = null, paseo = null, modules: overrides = {} } = {}) {
  const reads = [];
  const native = { Platform: { OS: platform } };
  Object.defineProperties(native, {
    TurboModuleRegistry: { enumerable: true, get() { reads.push("TurboModuleRegistry"); return { get: () => null }; } },
    NativeModules: { enumerable: true, get() { reads.push("NativeModules"); return {}; } },
    PushNotificationIOS: { enumerable: true, get() { assert.fail("Loading the plugin must not initialize unrelated native modules"); } },
  });
  const modules = {
    react: { useEffect() {}, useSyncExternalStore: (_sub, snap) => snap() },
    "react/jsx-runtime": {},
    "react-native": native,
    "@getpaseo/plugin": plugin,
    "@getpaseo/plugin/client": {
      usePaseo: () => paseo, defineTranslations, useTranslation: () => ({ locale: "en", t: (key) => key }),
      useRpc: () => async () => ({ ok: true }), useAgent: () => null, useActionScope: () => null, useActionHandler() {},
    },
    "@getpaseo/plugin/client/ui": {},
    "@tanstack/react-query": { useQuery: (options) => options },
    zod,
  };
  for (const [name, value] of Object.entries(overrides)) modules[name] = { ...modules[name], ...value };
  const sandbox = {
    module: { exports: {} },
    require(name) { assert.ok(name in modules, `Unexpected runtime dependency: ${name}`); return modules[name]; },
  };
  Object.defineProperty(sandbox, "localStorage", {
    get() { assert.equal(platform, "web", "Native clients must not access browser storage"); return storage; },
  });
  sandbox.exports = sandbox.module.exports;
  runInNewContext(code, sandbox);
  return { exports: sandbox.module.exports, reads };
}

test("Worker cards submit answers and permission decisions and can open the native session", async () => {
  const calls = [];
  const pendingRequests = [{ id: "request" }, { id: "other-request" }];
  let snapshot = { tickets: [{ id: "ticket", workerAgentId: "worker", pendingRequests }] };
  let questionDraft;
  const jsx = (component, props) => ({ ...props, component });
  const { exports } = load(requestCardBundle, "ios", { modules: {
    react: {
      useState: (value) => typeof value === "object" && value && "active" in value
        ? [questionDraft ?? value, (update) => { questionDraft = update(questionDraft ?? value); }]
        : [value, () => {}],
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@getpaseo/plugin/client": { useRpc: (contract) => async (input) => { calls.push({ name: contract.name, ...input }); return { ok: true }; } },
    "@getpaseo/plugin/client/ui": { useToast: () => ({ error: assert.fail }) },
    "@tanstack/react-query": {
      useQueryClient: () => ({
        cancelQueries: async () => {}, invalidateQueries: () => {},
        setQueriesData: (_key, update) => { snapshot = update(snapshot); },
      }),
      useMutation: (options) => ({ isPending: false, mutate: async (input) => { await options.mutationFn(input); await options.onSuccess(undefined, input); } }),
    },
  } });
  const card = (kind, input) => exports.WorkerRequestCard({
    hostId: "host", threadId: "thread", ticket: { id: "ticket", title: "Worker task" }, agentId: "worker",
    request: { id: "request", name: kind, kind, input },
    theme: { colors: { surface0: "#ffffff", surface1: "#f8fafc", surface2: "#f1f5f9", border: "#cbd5e1", foreground: "#0f172a", foregroundMuted: "#475569", accent: "#2563eb" } },
    navigation: { openAgent: (input) => calls.push(input) },
  });
  const buttons = (tree) => Array.from(tree.children.at(-1).children).filter((child) => child?.onPress);
  const question = card("question", { questions: [{ header: "color", question: "Which color?", options: [{ label: "Blue" }] }] });
  const [openQuestion] = buttons(question);
  assert.equal(openQuestion.label, "Answer in Worker session");
  openQuestion.onPress();
  const answers = [{ header: "color", selections: ["Blue"], text: "" }];
  const fields = question.children[1];
  const firstForm = fields.component(fields);
  assert.equal(firstForm.children.at(-1).children.at(-1).disabled, true);
  firstForm.children[0].children.flat().find((child) => child?.accessibilityRole === "radio").onPress();
  const secondForm = fields.component(fields);
  assert.equal(secondForm.children.at(-1).children.at(-1).disabled, false);
  await secondForm.children.at(-1).children.at(-1).onPress();
  assert.deepEqual(Array.from(snapshot.tickets[0].pendingRequests), [pendingRequests[1]]);
  const [allow, deny, open] = buttons(card("tool"));
  assert.equal(open.label, "Open Worker session");
  await allow.onPress();
  await deny.onPress();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { agentId: "worker" },
    { name: "superagent.respond_to_permission", threadId: "thread", ticketId: "ticket", agentId: "worker", requestId: "request", behavior: "answer", answers },
    { name: "superagent.respond_to_permission", threadId: "thread", ticketId: "ticket", agentId: "worker", requestId: "request", behavior: "allow" },
    { name: "superagent.respond_to_permission", threadId: "thread", ticketId: "ticket", agentId: "worker", requestId: "request", behavior: "deny" },
  ]);
});

test("pending questions stay outside the Router's scrollable transcript and disappear when resolved", () => {
  const jsx = (type, props) => ({ type, props });
  const { exports } = load(chatMessagesBundle, "ios", { modules: {
    react: { useMemo: (fn) => fn(), useRef: (current) => ({ current }), useState: (value) => [value, () => {}] },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@getpaseo/plugin/client/ui": { ScrollView: "ScrollView" },
  } });
  const question = { id: "q1", kind: "question", name: "Pi select", input: { questions: [{ question: "Which color?" }] } };
  const permission = { id: "p1", kind: "tool", name: "shell" };
  const render = (pendingRequests) => exports.ChatMessages({
    hostId: "host", threadId: "thread", entries: [],
    tickets: [{ id: "ticket", workerAgentId: "worker", status: "running", pendingRequests }],
    theme: { colors: { border: "#ccc" } }, metrics: { compact: true, maxWidth: 820 },
  }).props.children;
  const [transcript, questions] = render([question, permission]);
  assert.equal(transcript.props.children.props.children.at(-1)[0].props.children.props.request, permission);
  assert.equal(questions.props.testID, "worker-questions");
  assert.equal(questions.props.children.props.children[0].props.request, question);
  assert.equal(render([permission])[1], null);
});

function stateHook({ subscription = "connecting", cachedRevision = null } = {}) {
  const invalidated = [], subscribed = [];
  let onEvent = null;
  const { exports } = load(queryBundle, "web", { modules: {
    react: { useRef: (v) => ({ current: v }), useState: (v) => [v, () => {}] },
    "@tanstack/react-query": {
      useQueryClient: () => ({
        getQueryData: () => (cachedRevision ? { revision: cachedRevision } : undefined),
        invalidateQueries: async (options) => { invalidated.push(options); },
      }),
    },
    "@getpaseo/plugin/client": {
      useRpc: () => async () => ({}),
      useSubscription: (contract, input, handler) => { subscribed.push({ name: contract.name, input }); onEvent = handler; return { status: subscription }; },
    },
  } });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  return { exports, push: (revision) => onEvent({ revision }), get invalidated() { return plain(invalidated); }, get subscribed() { return plain(subscribed); } };
}

test("a live state subscription refetches only for a newer revision and slows polling to a fallback", () => {
  const h = stateHook({ subscription: "live", cachedRevision: "boot.4" });
  assert.equal(h.exports.useSuperagentState("host", { threadId: "t1" }).refetchInterval, 30_000);
  assert.deepEqual(h.subscribed, [{ name: "superagent.state_events", input: { attempt: 0 } }]);
  h.push("boot.4");
  assert.deepEqual(h.invalidated, []);
  h.push("boot.5");
  assert.deepEqual(h.invalidated, [{ queryKey: ["superagent", "state", "host", { threadId: "t1" }], exact: true }]);
});

test("a closed or failed state subscription falls back to 3-second polling, and a disabled query ignores pushes", () => {
  for (const status of ["connecting", "closed", "error"]) {
    assert.equal(stateHook({ subscription: status }).exports.useSuperagentState("host").refetchInterval, 3000);
  }
  const disabled = stateHook({ subscription: "live" });
  disabled.exports.useSuperagentState("host", {}, false);
  disabled.push("boot.9");
  assert.deepEqual(disabled.invalidated, []);
});

for (const platform of ["ios", "android", "web"]) {
  test(`full plugin loads and registers Paseo 0.20.3 contributions on ${platform} without initializing unrelated native modules`, () => {
    const { exports, reads } = load(clientBundle, platform);
    const registrations = [];
    const client = Object.fromEntries([
      "addScreen", "addSidebarHeaderItem", "addAgentPanel", "addChatFooterItem",
      "addAction", "addKeybinding", "addCommandCenterItem", "addSettingsScreen", "addSlashCommand",
    ].map((name) => [name, (item) => registrations.push([name, item])]));
    assert.equal(typeof exports.default(client), "function");
    assert.ok(registrations.some(([n, i]) => n === "addSidebarHeaderItem" && i.id === "main"));
    assert.ok(registrations.some(([n, i]) => n === "addAgentPanel" && i.id === "monitor" && i.minWidth === 300));
    // A chat-footer injection covered the last transcript line on the host; ticket controls live in the Worker modal header.
    assert.ok(!registrations.some(([n]) => n === "addChatFooterItem"));
    assert.ok(registrations.some(([n, i]) => n === "addAction" && i.id === "open"));
    assert.ok(registrations.some(([n, i]) => n === "addKeybinding" && i.action === "open"));
    assert.deepEqual(reads, []);
  });
}

test("browser helpers are safe no-ops on native clients and read send shortcut on web", () => {
  const { exports: ios } = load(webBundle, "ios");
  const unexpected = () => assert.fail("Native clients must not call browser APIs");
  assert.equal(ios.readWebSendShortcut(), "enter");
  ios.subscribeWebReducedMotion(unexpected)();
  assert.equal(ios.startWebRotation({ get animate() { unexpected(); } }), undefined);
  assert.equal(ios.startWebPulse({ get animate() { unexpected(); } }), undefined);
  const { exports: web } = load(webBundle, "web", { storage: { getItem: (k) => (k === "@paseo:app-settings" ? '{"sendShortcut":"mod-enter"}' : null) } });
  assert.equal(web.readWebSendShortcut(), "mod-enter");
});
