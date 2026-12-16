# Image Worker Autostart Implementation Plan

**Goal:** Deliver image messages through an existing usable Worker or a default Worker launched through startTicket.

**Architecture:** Preserve existing subscribed fan-out. Re-subscribe an available local Worker before creating a default ticket. Serialize app image intake per thread, outside the global IM chain. Deliver images with the initial SDK create prompt, not a placeholder turn. Keep image payloads in request-owned memory during launch retries, metadata in durable state, and return errors to retain the client failed draft.

**Precheck:** Baseline origin/main 0e7026a; feature/image-worker-autostart. Protect text routing, slash targeting, permission gates, RPC schemas and image limits. No dependencies, settings or second launch lifecycle. Changes: engine.ts (routing), workers.ts (SDK create images), lifecycle.test.mjs (behavior), usage docs (contract), approved spec and this execution checklist (handoff).

- [x] Replace the no-Worker rejection test with automatic launch and reuse tests; add concurrency, failure, permission and cancellation cases. Initial image regression run: 7 failures, 2 passes; additional review regressions also failed before fixes.
- [x] Add automatic ticket/re-subscription in intake, per-thread image serialization and SDK creation images; mark unsuccessful image triggers failed and throw without Router fallback. Exclude pending images from Router batch selection. Fence request-owned launches from watchdog and fail interrupted image tickets during recovery.
- [x] Run focused tests, full `npm test`, and `npm run typecheck`. Independent review passed after startup ownership, recovery and fan-out fixes. Final checks: images 18/18, full suite 490/490, zero skipped, typecheck and pack:check passed.
- [x] Update usage/design and workspace tracking with results. Diff whitespace and changed-source placeholder checks passed. No test services or browser tabs were started. Existing tracker-system Vite/uvicorn processes belong to other work and were left untouched. No commit, push, install or reload performed.

**Recovery boundary:** Failed drafts retain actual images only in the client process; durable state stores metadata. Restart/crash cannot replay images. Ticket retry does not claim image redelivery; user restores and resends the failed draft.

**Evidence:** `/home/fenghaolin/.cache/tmp/opencode/superagent-image-worker-tests.log` and `/home/fenghaolin/.cache/tmp/opencode/superagent-image-worker-pack.log`. Dependencies installed with the existing lockfile via `npm ci --ignore-scripts --no-audit --no-fund`; no dependency files changed. Real Paseo/provider and browser end-to-end verification were not run because installation/reload is outside the authorized scope.
