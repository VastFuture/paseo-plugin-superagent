# Superagent Workbench UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Reduce the time needed to find a conversation, understand its progress, act on pending work, and recover from common chat failures.

**Architecture:** Keep all behavior client-side and derive it from the existing `SuperagentSnapshot`. Reuse existing thread/ticket labels, RPCs, UI primitives, and React Native controls. Add no backend fields, RPCs, dependencies, or routing changes.

**Tech Stack:** TypeScript, React Native primitives, Paseo plugin UI, TanStack Query, Node test runner, esbuild client harness.

---

## Scope and evidence

状态：`PLAN_READY` / `WORKTREE_READY` / `BOARD_REGISTERED` / `PRECHECK_PASSED`。用户已批准设计与实施。延续同一工作台任务和已安装的 `51c8d9a`，复用既有分支，不创建依赖未合并提交的新分支。目标仓没有 AGENTS.md/CLAUDE.md；无新依赖或后端改动。

范围补齐：中英文文案分别由 `shared/locales/en.ts`、`shared/locales/zh-CN.ts` 维护；紧凑进度摘要放在 `client/chat-progress.tsx`，避免继续膨胀 `ChatScreen`。纯派生逻辑使用设计中允许的 `shared/chat-view.ts`，统一筛选、待处理和进度的含义。此三类文件来源为已批准需求。

- Worktree: `/home/fenghaolin/workspace/prj/develop/openai/zcs/.worktrees/paseo-plugin-superagent-reliability`
- Branch: `fix/superagent-reliability`
- Existing client test harness: `tests/chat-ux-client.test.mjs`
- Existing browser runner: `/home/fenghaolin/.cache/tmp/opencode/superagent-ux-browser/run.mjs`
- Protected behavior: Router/Worker execution, IM admission, approvals, subscriptions, state schemas, and RPC contracts.
- No commit, push, plugin reload, or plugin reinstall is part of this plan unless separately authorized.

## File map

| File | Responsibility in this plan |
|---|---|
| `client/chat-sidebar.tsx` | Local search/filter and pending-work entry points |
| `client/chat-screen.tsx` | Pass custom tab labels, render progress summary, clear resend pending state |
| `client/chat-messages.tsx` | Detect unseen entries while reading history and show jump-to-latest control |
| `client/chat-tabs-store.ts` | Reuse existing draft/save behavior; change only if a failing recovery test proves necessary |
| `shared/chat-view.ts` | Only if sidebar derivation cannot stay readable in `chat-sidebar.tsx` |
| `tests/chat-ux-client.test.mjs` | Component behavior and failure recovery |
| `tests/chat-view.test.mjs` | Pure search/filter derivation, only if `shared/chat-view.ts` is created |
| `docs/superpowers/specs/2026-12-13-superagent-workbench-ux-design.md` | Approved design and acceptance contract |

## Task 1: Fix resend feedback and lock the current UX contract

**Files:**
- Modify: `client/chat-screen.tsx:117-122`
- Test: `tests/chat-ux-client.test.mjs`

- [x] Add a focused test or harness assertion that a successful resend clears the local pending marker while a rejected resend keeps the original message and reports an error.
- [x] Run the focused test and confirm the current success path leaves the marker set or otherwise fails the intended assertion.
- [x] Clear the resend pending state only after the resend RPC succeeds; keep the existing error Toast path unchanged.
- [x] Run `node --test --test-timeout=20000 tests/chat-ux-client.test.mjs` and confirm the focused suite passes.

## Task 2: Add thread search and status filters

**Files:**
- Modify: `client/chat-sidebar.tsx:38-52,257-281`
- Modify: `client/chat-screen.tsx:144`
- Test: `tests/chat-ux-client.test.mjs`

- [ ] Extend sidebar props with the read-only `tabs?.titles` map and pass it from `ChatScreen`.
- [ ] Add a labeled search input and four compact filters: all, active, needs attention, and closed.
- [ ] Filter by server title, summary/preview, and custom tab title; preserve existing ordering and close behavior.
- [ ] Show a clear-search/clear-filter action when the result is empty; do not change persisted tabs or server state.
- [ ] Add client harness coverage for matching custom title, active/closed filtering, and a recoverable empty result.
- [ ] Run the focused client tests and typecheck.

## Task 3: Add the pending-work entry point

**Files:**
- Modify: `client/chat-sidebar.tsx:120-180`
- Test: `tests/chat-ux-client.test.mjs`

- [ ] Derive pending questions/permissions, failed tickets, and undelivered IM deliveries from the existing snapshot.
- [ ] Render one compact attention summary above the Router card only when at least one item exists.
- [ ] Make each item select the owning Thread; leave approval, retry, and delivery actions on their existing cards/RPCs.
- [ ] Add tests for zero attention items, mixed attention counts, and selecting the owning Thread.
- [ ] Run the focused client tests and typecheck.

## Task 4: Add the conversation progress summary

**Files:**
- Modify: `client/chat-screen.tsx:75-177`
- Test: `tests/chat-ux-client.test.mjs`

- [x] Derive the current thread status, pending trigger count, active Worker count, and pending request count from existing selectors.
- [x] Render a compact summary between the tab bar and message list; hide it for a new conversation and use existing loading/error states when data is unavailable.
- [x] Make an active Worker summary open the existing Worker inspection modal where a Worker ID exists.
- [x] Add tests for idle, evaluating, running, and pending-request summaries.
- [x] Run the focused client tests and typecheck.

## Task 5: Add unseen-message navigation

**Files:**
- Modify: `client/chat-messages.tsx:44-128`
- Test: `tests/chat-ux-client.test.mjs`

- [x] Track whether the reader is following the bottom and count new persisted entries that arrive while following is false.
- [x] Render an accessible “new messages” control near the bottom only when unseen entries exist.
- [x] On activation, scroll to the end, restore following mode, and clear the count; preserve existing automatic follow behavior when already at the bottom.
- [x] Cover the no-count, count increment, and jump-to-latest behaviors with the existing client harness or a focused pure helper test.
- [x] Run the focused client tests and typecheck.

## Task 6: Keyboard/mobile and error-state polish

**Files:**
- Modify: `client/chat-sidebar.tsx`
- Modify: `client/chat-screen.tsx`
- Modify: `client/chat-composer.tsx` only if a failing test identifies a real send/recovery gap
- Test: `tests/chat-ux-client.test.mjs`

- [ ] Verify every new control has an accessible role/name and works without hover or right-click.
- [ ] Keep desktop Enter/Mod+Enter send semantics and compact layout behavior unchanged.
- [ ] Add only the smallest missing focus or submit behavior proven by a test; do not add a new shortcut system.
- [ ] Run the client test suite and the browser runner in wide dark, narrow, loading/error, search/filter, pending-work, resend, and new-message states.

## Task 7: Full verification and delivery check

**Files:**
- Modify: `docs/superpowers/plans/2026-12-13-superagent-workbench-ux.md`
- Modify: `docs/superpowers/specs/2026-12-13-superagent-workbench-ux-design.md` only when implementation changes the approved contract

- [ ] Run `npm test`.
- [ ] Run `npm run typecheck`.
- [ ] Run `npm run pack:check`.
- [ ] Run `git diff --check` and inspect changed files for secrets, placeholders, skipped tests, and unrelated edits.
- [ ] Run the browser verification for wide desktop, narrow/compact, dark theme, normal flow, failure flow, and keyboard/accessibility flow; record Console, Page, and Network results.
- [ ] Check test processes, browser processes, ports, and temporary evidence; clean only resources started by this task.
- [ ] Run an independent read-only review of the final diff; fix P0/P1 findings before claiming completion.
- [ ] Do not commit, push, reload, or reinstall without a new explicit authorization.

## Explicitly skipped

- Server-side search, pagination, notifications, batch actions, new persistence fields, new RPCs, new dependencies, visual redesign, and routing changes.
- Real IM/provider integration and production deployment.

## Verification evidence

- Focused client and view tests: 16/16 passed (`tests/client-loading.test.mjs`, `tests/chat-ux-client.test.mjs`, `tests/chat-view.test.mjs`).
- Full regression: 443/443 passed, 0 failed, 0 skipped. Log: `/home/fenghaolin/.cache/tmp/opencode/ux-workbench-final.log`.
- `npm run typecheck`: passed. Log: `/home/fenghaolin/.cache/tmp/opencode/ux-workbench-typecheck.log`.
- `npm run pack:check`: passed; 112 package files. Log: `/home/fenghaolin/.cache/tmp/opencode/ux-workbench-pack2.log`.
- `git diff --check`: passed.
- Synthetic browser runner: search, filter, attention summary, rename, resend, failed-ticket, narrow sidebar and keyboard send passed; Console/Page/Network errors 0. Evidence: `/home/fenghaolin/.cache/tmp/opencode/ux-browser-workbench7.log`, screenshots under `/home/fenghaolin/workspace/prj/develop/openai/zcs/_sandbox/superagent-ux/`.
- Concurrency regression: resend completion leaves a concurrent normal send pending; failed draft remains available when the composer has been rebuilt or already contains newer text. Covered in `tests/chat-ux-client.test.mjs`.
- Real Paseo host persistence, real IM/provider delivery and mobile native rendering remain unverified by design.
