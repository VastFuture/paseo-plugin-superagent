# Superagent Worker commands

## Contract and precheck

Status: `PLAN_READY` / `WORKTREE_READY` / `BOARD_REGISTERED` / `PRECHECK_PASSED`.
Authorization: user confirmed the commands workstream. No commit, push, install, reload, or real desktop acceptance. Existing inline-rename edits are preserved.
Baseline: HEAD `052f1a3`, branch `fix/superagent-reliability`, existing shared worktree. No repository AGENTS.md/CLAUDE.md or CI configuration. No remote CI/deployment claims.

Goal: `/` in the Superagent composer lists commands/skills advertised by an associated subscribed Worker. Selecting an entry pins that ticket and agent. Send delivers the original slash text to that Worker only, through the existing permission-aware `sendToWorker` path. No Router interpretation or broadcast.

Options: native Worker modal alone does not meet the main-composer request; filesystem scanning cannot discover provider built-ins; live `commands()` plus targeted dispatch is the selected minimal slice. Zero Workers shows an explanatory empty state; launching Workers become available after a real agent is attached; running/waiting Workers use their actual session. No temporary Agent or command discovery without a real Worker.

Protection: ordinary dispatch, IM allowlists, approval responses, Router evaluation, subscription membership, and existing RPC inputs remain unchanged. Explicit command targets are optional additive fields. No provider internals or directory scans. `kind` absent means unclassified. Provider errors and rejected sends remain visible; no Router fallback. Command sends are not eligible for history resend because replay can repeat side effects.

Provider contract: installed `@getpaseo/plugin` / `@getpaseo/client` public types and https://paseo.sh/docs/sdk/agents.md. `commands()` returns `{commands,error}`, `send(text,{activeTurnBehavior:"steer"})` accepts slash text. Real provider interpretation is not yet verified and must not be claimed from mock tests.

## File budget and traceability

| Files | Reason / responsibility |
|---|---|
| `shared/rpc.ts`, `shared/model.ts`, `shared/chat.ts` | Explicit requirement: command catalog RPC, pinned ticket/agent target on dispatch/history, prevent replay |
| `server/engine.ts`, `index.server.ts` | Safety boundary: validate conversation/subscription/agent identity and command name, reuse permission-aware send, record delivery/failure |
| `client/chat-composer.tsx`, `client/chat-screen.tsx`, `client/worker-commands.tsx` | Explicit requirement: live suggestions, selection, targeted submit and failure recovery |
| `shared/locales/en.ts`, `shared/locales/zh-CN.ts` | Explicit requirement: localized loading/empty/error/target feedback |
| `tests/lifecycle.test.mjs`, `tests/chat-ux-client.test.mjs` | Nontrivial logic: actual engine delivery and UI behavior/failure tests |
| `docs/usage.md`, `docs/usage-EN.md`, this plan | User guide and sole task/verification owner |

Not doing: attachments, standalone Agent picker, new dependencies/config/database, temporary sessions, filesystem discovery, Router tools, broad refactors, or duplicate design/report artifacts.

## Execution

- [x] Add failing engine tests: live catalog, original slash to one Worker, followed-thread no prefix, stale/foreign/unsubscribed targets, pending permission, provider catalog/send failures, protected approval commands, no Router fallback/replay.
- [x] Add optional pinned target schema and catalog RPC; implement using existing conversation guards, bounded calls and `sendToWorker`; run focused lifecycle tests/typecheck.
- [x] Add failing client tests: slash menu, selected target, no Worker/empty/error/retry, command selection and failed text+target recovery; implement with existing UI primitives and TanStack Query.
- [ ] Verify Superagent route in isolated browser: wide/narrow, loading/empty/provider error, keyboard selection, exact target dispatch and failed draft. Use existing browser runner and source components; mock results prove UI only.
- [x] Run full tests and typecheck. Package dry-run, independent review, isolated browser pass, and usage-doc update remain open.

## Manual stop and host-driven turns

Approved scope: a host-initiated cancel or a host-typed turn must pause the Worker, not fail it or become a task result.

- `server/engine.ts` `onWorkerTurnAfter`: consumes an engine-turn marker. `canceled` pauses the ticket to `waiting` (stays subscribed) unless an engine interrupt (watchdog/reload) caused it; a turn with no engine marker is host-driven and pauses without retry or Router report.
- `pauseHumanTurn`: guarded pause by agent/attempt/startedAt (harvests a completed report for the ticket card); no retry, no `Worker failed` report, no Router eval.
- `engineTurns` is marked by every engine send (`sendToWorker`, launch, retry continue); `engineInterrupts` marks watchdog interrupt and timeout reload so those aborted turns keep running.
- `agent.turn.before` (`onWorkerTurnBefore`) marks a host-started turn on a `waiting` Worker as `running` and resets `startedAt`; `humanTurns` keeps idle/reconcile settles from reporting it to Router, and the turn-end returns to `waiting`.
- Consequence: follow-up messages keep steering the same Worker instead of Router dispatching a new one.
- Tests: host cancel pauses; host completed/failed turn pauses and stays addressable; engine interrupt keeps running; engine completed turn still reports to Router; host-started turn on a waiting Worker shows running then pauses back.

## Follow-up: worker chat toolbar

The host `addChatFooterItem` injection (`WorkerChatFooter`) could cover the last transcript line. Removed that contribution; ticket status, conversation, stop-direct, and open-session now live in the plugin-owned Worker modal header. `tests/client-loading.test.mjs` asserts no chat-footer registration; browser screenshot `_sandbox/superagent-commands/05-worker-modal-header.png`.

## Follow-up: archive terminal tickets

Terminal tickets (`failed`/`completed`/`canceled`) can be archived from the tasks list: the action archives the Worker agent and owned workspace, sets `Ticket.archivedAt`, and hides the ticket from the panel, thread status, failed counts, and attention summaries. Retrying an archived ticket clears `archivedAt`. `tests/lifecycle.test.mjs` and `tests/chat-view.test.mjs` cover it; browser screenshot `_sandbox/superagent-commands/06-archive-terminal.png`.

## Follow-up: composer history

ArrowUp/ArrowDown on web recall sent messages per composer draft key (last 50), with a saved draft restored when moving past the newest entry; typing resets browsing. `tests/chat-ux-client.test.mjs` and the isolated browser check cover it.

## Follow-up: image attachments and persistent history

- Composer attaches images by file picker or clipboard paste on web/desktop (max 4, 10 MiB each, 20 MiB total), shows removable chips, sends base64 images with text through `superagent.dispatch` only to subscribed Workers (or a pinned command target); rejects image messages with no subscribed Worker; failed sends keep text + images for restore; image triggers are not resendable.
- Sent-message history persists in `localStorage` per composer draft key (last 50), and arrow-key handling is attached for all web layouts (Enter-to-send still respects compact layout).
- Browser evidence `_sandbox/superagent-commands/07-image-attached.png`; reload/paste/history persistence verified.

## Follow-up: slash eligibility and empty hint

- `/` now targets any live (`running`/`waiting`) Worker associated with the conversation even when it is not subscribed, and closed conversations are allowed (the command reopens them); terminal/retired/foreign targets still reject.
- Typing `/` with no eligible Worker renders the explanatory hint instead of nothing; full-width `／` is also recognized.
- Covered by `tests/lifecycle.test.mjs`, `tests/execution.test.mjs`, `tests/chat-ux-client.test.mjs`.

## Follow-up: slash completion popover

- Replaced the full-width in-flow command list with a compact popover anchored above the composer (absolute, no layout shift, max height 300 with scrollable rows).
- Typing after `/` filters commands; rows show name, argument hint, description, and skill badge; active row highlighted; keyboard ↑/↓ moves, Enter/Tab inserts, Esc dismisses; typing arguments closes the menu; mouse hover syncs the active row.
- Browser evidence `_sandbox/superagent-commands/08-slash-popover.png`, `09-slash-filter.png`, `10-slash-popover-narrow.png`; covered by `tests/chat-ux-client.test.mjs`.

## Verification

Delivered on branch `fix/superagent-reliability`, commit `5911f31`, pushed.

- `npm test` → 462 pass / 0 fail.
- `node --import ./tests/register-typescript.mjs --test tests/lifecycle.test.mjs` → 190 pass (7 command + 4 host-turn tests included).
- `node --import ./tests/register-typescript.mjs --test tests/chat-ux-client.test.mjs` → 16 pass.
- `npm run typecheck` → clean.
- Isolated browser (`_sandbox/superagent-commands`): `/` shows the live catalog; picking `review` inserts `/review `; dispatch carried `{ task: "/review src/app.ts", workerCommand: { ticketId: "ticket-cmd", agentId: "worker-cmd" } }`; wide/narrow screenshots; no console/page errors.
- `npm pack --dry-run` → 114 files, 3.2 MB unpacked, `client/worker-commands.tsx` included.
- Installed into Paseo desktop: daemon `0.21.1` (satisfies `>=0.20.3`), plugin `superagent` reloaded from this worktree, `running`/`enabled`, `Plugin ready` + `engine primed`, no post-reload errors.
- Not claimed: real Provider slash interpretation and real host stop behavior; those remain user acceptance scope.
