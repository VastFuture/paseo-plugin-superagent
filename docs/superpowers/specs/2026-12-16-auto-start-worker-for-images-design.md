---
title: Auto-start a Worker for image messages
date: 2026-12-16
status: implemented-pending-runtime-verification
---

# Auto-start a Worker for image messages

## Goal

When a user submits an image in a Superagent conversation without a currently subscribed Worker, Superagent starts the normal default Worker lifecycle and delivers the original text and image to that Worker. Router inference must not receive image payloads.

## Existing behavior

`server/engine.ts` rejects image messages when `subscribedTickets()` returns no running or waiting Worker. The client allows image selection before submission, so the user sees the failure only after sending.

## Design

### Reuse before creation

The intake path keeps the existing direct-delivery path when the current thread has a subscribed `running` or `waiting` Worker. This preserves fan-out behavior and avoids creating duplicate Workers.

When images are present and no subscribed Worker is available, reuse and re-subscribe the first non-archived, non-retiring, non-speculative local `running/waiting` Worker. Workers belonging to another thread are not selected through this reuse rule. Existing subscribed fan-out is unchanged.

When no reusable Worker is available:

1. Create one normal, non-speculative, subscribed default ticket for the current thread.
2. Persist the trigger and ticket before starting the Worker.
3. Start the ticket through the existing `startTicket()` lifecycle. Its first task contains the original text and images through the SDK's `agents.create({ prompt, images })` contract. No placeholder turn is created.
4. Keep image bytes in a request-owned map during launch retries, and release them when launch settles. Existing Workers continue to use the normal Worker send path.
5. Mark the trigger delivered only after the Worker send succeeds.

The ticket must use the same provider, workspace, retry, timeout, permission, and report behavior as a Router-created default ticket. No image-specific Worker lifecycle is added. Register the request-owned payload before publishing its ticket; watchdog reconciliation skips that ticket until the owning request settles.

### Failure behavior

- Invalid or oversized images keep the existing validation behavior.
- If Worker launch fails, the ticket follows the existing launch failure and retry rules. The trigger remains inspectable and is marked failed only when delivery cannot complete through the normal lifecycle.
- If the Worker becomes unavailable before delivery, do not send the image to Router or another Worker. Return the existing Worker error and preserve the trigger for retry/inspection.
- A failed image delivery returns an RPC error so the client retains its failed draft. Persist only the existing image metadata in the trigger; do not add base64 image data to durable state. A process restart marks interrupted image triggers failed; the user must restore the draft or attach the images again. Ticket retry alone does not replay images.
- Recovery also fails the associated pending/launching ticket without an agent, preventing watchdog launch with a missing image payload. Dispatch decisions provide the existing trigger-to-ticket link.
- A partially successful fan-out returns an error naming successful and failed targets. Draft resend targets all subscriptions; unsubscribe successful targets before resending to avoid duplicate work.

### Concurrency

The check for an existing subscribed Worker and automatic creation are serialized per conversation for app image submissions. This covers launch and delivery without blocking the global IM intake chain. Existing origin serialization remains unchanged.

## Scope

Implementation files:

- `server/engine.ts`: automatic ticket creation and post-launch image delivery.
- `server/workers.ts`: pass images into the existing SDK agent creation call.
- `tests/lifecycle.test.mjs`: regression coverage for reuse, automatic creation, successful delivery, and launch failure.
- `docs/usage.md` and `docs/usage-EN.md`: image behavior and recovery limits.

No changes are required to the RPC schema, image limits, client composer, IM attachment downloaders, or Router prompt contracts.

## Verification

The regression tests must prove:

1. A running subscribed Worker still receives an image directly.
2. A waiting subscribed Worker is reused without creating another ticket.
3. An image with no subscribed Worker creates one normal subscribed ticket and sends the image after the Worker receives an agent ID.
4. Two concurrent image submissions do not create duplicate automatic tickets.
5. Worker launch failure does not send the image to Router and leaves the ticket/trigger observable through existing failure state.

Run `npm test` and `npm run typecheck` after implementation.
