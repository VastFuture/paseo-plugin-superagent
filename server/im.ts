import path from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import type { ImCardSubmission, TriggerOrigin } from "../shared/model";
import type { ReplySink } from "./engine";
import type { ImRequestCard } from "./im-requests";
import { resolvePaseoHome } from "./store";

export function resolveImInboxDir(configured: string | undefined): string {
  const value = configured?.trim() ?? "";
  if (value && path.isAbsolute(value)) return path.resolve(value);
  if (value) console.warn(`[superagent] imInboxDir ${JSON.stringify(value)} is not an absolute path; using the default inbox`);
  return path.join(resolvePaseoHome(), "plugin-data", "superagent", "inbox");
}

export class SeenSet {
  private set = new Set<string>();
  constructor(private readonly limit = 1000) {}
  check(id: string): boolean {
    if (this.set.has(id)) return true;
    this.set.add(id);
    if (this.set.size > this.limit) {
      for (const old of [...this.set].slice(0, this.set.size - this.limit)) this.set.delete(old);
    }
    return false;
  }
}

export function abortableTimeout(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; cleanup(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort();
  if (external?.aborted) controller.abort();
  external?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup() { clearTimeout(timer); external?.removeEventListener("abort", onAbort); },
  };
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
    signal.addEventListener("abort", done, { once: true });
  });
}

export interface InboundMessage {
  origin: TriggerOrigin;
  threadKey: string;
  title: string;
  text: string;
  sender: string;
  context?: boolean;
  replyTo?: string[];
  imCardSubmission?: ImCardSubmission;
}

export interface InboundDrop {
  origin: TriggerOrigin;
  threadKey: string;
  title: string;
  text: string;
  sender: string;
  reason: string;
  replyTo?: string[];
}

export type TriggerHandler = (message: InboundMessage) => void;
export type DropHandler = (drop: InboundDrop) => void;

export interface ImSource {
  readonly channel: TriggerOrigin["channel"];
  start(onTrigger: TriggerHandler, onDrop?: DropHandler): Promise<void>;
  stop(): Promise<void>;
  send(origin: TriggerOrigin, text: string): Promise<string | null | void>;
  sendRequestCard?(origin: TriggerOrigin, card: ImRequestCard): Promise<string | null | undefined>;
}

export class ImManager implements ReplySink {
  private sources = new Map<string, ImSource>();
  private onTrigger: TriggerHandler | null = null;
  private onDrop: DropHandler | null = null;

  setHandler(onTrigger: TriggerHandler): void { this.onTrigger = onTrigger; }
  setDropHandler(onDrop: DropHandler): void { this.onDrop = onDrop; }
  has(channel: string): boolean { return this.sources.has(channel); }

  async register(source: ImSource): Promise<void> {
    if (this.sources.has(source.channel)) await this.stopChannel(source.channel);
    this.sources.set(source.channel, source);
    await source.start((m) => this.onTrigger?.(m), (d) => this.onDrop?.(d));
    console.log(`[superagent] IM source started: ${source.channel}`);
  }

  async stopChannel(channel: string): Promise<void> {
    const source = this.sources.get(channel);
    if (!source) return;
    this.sources.delete(channel);
    await source.stop().catch((e) => console.error(`[superagent] IM source stop failed: ${channel}`, e));
  }

  async stopAll(): Promise<void> {
    for (const channel of [...this.sources.keys()]) await this.stopChannel(channel);
  }

  async send(origin: TriggerOrigin, text: string): Promise<string | null> {
    const source = this.sources.get(origin.channel);
    if (!source) throw new Error(`IM channel ${origin.channel} is not running`);
    return (await source.send(origin, text)) ?? null;
  }

  async sendRequestCard(origin: TriggerOrigin, card: ImRequestCard): Promise<string | null | undefined> {
    return this.sources.get(origin.channel)?.sendRequestCard?.(origin, card);
  }
}
