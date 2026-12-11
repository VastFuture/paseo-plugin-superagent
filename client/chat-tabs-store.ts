import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { EMPTY_CHAT_TABS, sameChatTabs, type ChatTabs } from "../shared/chat-tabs";
import { superagentSaveChatTabsRpc } from "../shared/rpc";

type Save = (tabs: ChatTabs) => Promise<{ ok: boolean; error?: string | null }>;
interface HostTabs {
  tabs: ChatTabs | null; timer: ReturnType<typeof setTimeout> | null; retryTimer: ReturnType<typeof setTimeout> | null;
  dirty: boolean; failures: number;
}

const hosts = new Map<string, HostTabs>();
const listeners = new Set<() => void>();
const entry = (id: string) => hosts.get(id) ?? (hosts.set(id, { tabs: null, timer: null, retryTimer: null, dirty: false, failures: 0 }), hosts.get(id)!);
const emit = () => { for (const fn of [...listeners]) fn(); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

function persist(hostId: string, save: Save) {
  const item = entry(hostId);
  if (item.timer !== null) clearTimeout(item.timer);
  item.dirty = true;
  item.timer = setTimeout(() => {
    item.timer = null;
    const sent = item.tabs;
    if (!sent) return;
    const onFail = (err: unknown) => {
      console.warn("[superagent] saving chat tabs failed", err ?? "unknown error");
      if (++item.failures < 3) {
        if (item.retryTimer !== null) clearTimeout(item.retryTimer);
        item.retryTimer = setTimeout(() => { item.retryTimer = null; if (item.timer === null) persist(hostId, save); }, 2000);
      } else { item.failures = 0; item.dirty = false; }
    };
    void save(sent).then((res) => {
      if (!res.ok) return onFail(res.error ?? res);
      item.failures = 0;
      if (item.retryTimer !== null) { clearTimeout(item.retryTimer); item.retryTimer = null; }
      if (item.tabs && sameChatTabs(item.tabs, sent)) item.dirty = false;
    }, onFail);
  }, 300);
}

export function useChatTabs(hostId: string, saved: ChatTabs | null | undefined, loaded: boolean, failed: boolean) {
  const tabs = useSyncExternalStore(subscribe, () => entry(hostId).tabs, () => entry(hostId).tabs);
  const save = useRpc(superagentSaveChatTabsRpc);
  useEffect(() => {
    const item = entry(hostId);
    if (!item.tabs) {
      if (!loaded && !failed) return;
      item.tabs = saved ?? EMPTY_CHAT_TABS;
      emit();
      if (saved) persist(hostId, save);
      return;
    }
    if (saved && !item.dirty && !sameChatTabs(item.tabs, saved)) { item.tabs = saved; emit(); }
  }, [hostId, saved, loaded, failed, save]);

  const update = useCallback((change: (current: ChatTabs) => ChatTabs) => {
    const item = entry(hostId);
    if (!item.tabs) return;
    const next = change(item.tabs);
    if (sameChatTabs(item.tabs, next)) return;
    item.tabs = next;
    emit();
    persist(hostId, save);
  }, [hostId, save]);

  return { tabs, update };
}
