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

## Stage 0: manual stop no longer reports failure

Scope approved separately after the commands slice: a host-initiated turn cancel must pause the Worker, not fail it.

- `server/engine.ts` `onWorkerTurnAfter`: `canceled` now pauses the ticket to `waiting` (stays subscribed), unless an engine interrupt (watchdog/reload) caused it, in which case it re-watches the continuing turn.
- `server/engine.ts` `pauseCanceledTicket`: guarded pause by agent/attempt/startedAt; no retry, no `Worker failed` report, no Router eval.
- `engineInterrupts` marks engine-initiated `sendToWorker(interrupt)` and timeout `reload`, so those aborted turns keep running instead of pausing.
- Tests: host cancel pauses + next message steers the same Worker; engine interrupt keeps the Worker running.

Deferred to a later stage: distinguishing host-typed turns from engine turns (a manual steer currently still settles as if the Worker finished), and a "human takeover" state that keeps follow-ups on the same Worker. These change Router ownership semantics and need their own design.

## Verification

Commands + Stage 0, verified on branch `fix/superagent-reliability`, worktree unchanged HEAD `052f1a3`, uncommitted.

- `node --import ./tests/register-typescript.mjs --test tests/lifecycle.test.mjs` → 187 pass / 0 fail (includes 7 command + 2 host-cancel tests).
- `node --import ./tests/register-typescript.mjs --test tests/chat-ux-client.test.mjs` → 16 pass / 0 fail.
- `npm test` → 459 pass / 0 fail.
- `npm run typecheck` → clean.
- Not run: isolated browser verification, package dry-run, independent review, desktop/provider native interpretation. Do not claim those. Real Provider slash interpretation and real host stop behavior remain user acceptance scope.
