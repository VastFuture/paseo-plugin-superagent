import { useEffect, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePaseo, useRpc, useSubscription } from "@getpaseo/plugin/client";
import type { PaseoAgent } from "@getpaseo/client";
import type { RpcInput } from "@getpaseo/plugin";
import { superagentPiModesRpc, superagentStateEventsSubscription, superagentStateRpc } from "../shared/rpc";
import type { SuperagentSnapshot } from "../shared/model";
import type { ExecutionAgent } from "../shared/execution";

export const STATE_QUERY_KEY = ["superagent", "state"] as const;
export const STATE_POLL_MS = 3000;
export const STATE_LIVE_POLL_MS = 30_000;
export const STATE_RESUBSCRIBE_MS = 5000;

export function useSuperagentState(hostId: string, input: RpcInput<typeof superagentStateRpc> = {}, enabled = true) {
  const fetchState = useRpc(superagentStateRpc);
  const queryClient = useQueryClient();
  const queryKey = [...STATE_QUERY_KEY, hostId, input] as const;
  const keyRef = useRef(queryKey);
  keyRef.current = queryKey;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const [attempt, setAttempt] = useState(0);
  const state = useSubscription(superagentStateEventsSubscription, { attempt }, ({ revision }) => {
    try {
      if (!enabledRef.current || queryClient.getQueryData<SuperagentSnapshot>(keyRef.current)?.revision === revision) return;
      void queryClient.invalidateQueries({ queryKey: keyRef.current, exact: true });
    } catch (error) { console.warn("[superagent] state event handler failed", error); }
  });
  const ended = state.status === "closed" || state.status === "error";
  useEffect(() => {
    if (!ended) return;
    const timer = setTimeout(() => setAttempt((v) => v + 1), STATE_RESUBSCRIBE_MS);
    return () => clearTimeout(timer);
  }, [ended, attempt]);
  return useQuery({ queryKey, queryFn: () => fetchState(input), refetchInterval: state.status === "live" ? STATE_LIVE_POLL_MS : STATE_POLL_MS, enabled });
}

export interface ProviderSnapshotEntry {
  provider: string; status: string; enabled?: boolean; label?: string;
  models?: ReadonlyArray<{ id: string; label?: string; isDefault?: boolean; thinkingOptions?: ReadonlyArray<{ id: string; label?: string; description?: string; isDefault?: boolean }> | null }> | null;
  modes?: ReadonlyArray<{ id: string; label: string; description?: string }> | null;
}

interface CompactSnapshot {
  entries: ReadonlyArray<Omit<ProviderSnapshotEntry, "models"> & { models?: ReadonlyArray<{ id: string; label?: string; isDefault?: boolean; thinkingSet?: number }> | null }>;
  thinkingSets?: ReadonlyArray<{ options: ReadonlyArray<{ id: string; label?: string; description?: string; isDefault?: boolean }> }>;
}

export function expandCompactSnapshot(snapshot: CompactSnapshot): ProviderSnapshotEntry[] {
  const sets = snapshot.thinkingSets ?? [];
  return snapshot.entries.map((entry): ProviderSnapshotEntry => !entry.models ? entry : {
    ...entry,
    models: entry.models.map((m) => m.thinkingSet === undefined ? m : {
      ...m, thinkingOptions: sets[m.thinkingSet] ? sets[m.thinkingSet].options.map((o) => ({ ...o })) : null,
    }),
  });
}

export function useProviderSnapshot(hostId: string) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["superagent", "providers", hostId],
    queryFn: async (): Promise<ProviderSnapshotEntry[]> => {
      const read = async () => {
        const p = await paseo.providers.snapshot();
        return p.entries.length ? ([...p.entries] as ProviderSnapshotEntry[]) : p.compactSnapshot ? expandCompactSnapshot(p.compactSnapshot as CompactSnapshot) : [];
      };
      let entries = await read();
      for (let i = 0; i < 6 && entries.some((e) => e.status === "loading"); i++) {
        await new Promise((r) => setTimeout(r, 1500));
        entries = await read();
      }
      return entries;
    },
    staleTime: 60_000, retry: 1,
  });
}

export function usePiPermissionModes(hostId: string) {
  const fetchModes = useRpc(superagentPiModesRpc);
  return useQuery({ queryKey: ["superagent", "pi-modes", hostId], queryFn: () => fetchModes({}), staleTime: 60_000, retry: 1 });
}

export interface AgentObservation { agent?: ExecutionAgent | null; loading: boolean; error: boolean }

export function useExecutionAgents(hostId: string, agentIds: string[]): Record<string, AgentObservation> {
  const paseo = usePaseo();
  const client = useQueryClient();
  const ids = [...new Set(agentIds)].sort();
  const key = JSON.stringify(ids);
  useEffect(() => {
    const scope = new Set<string>(JSON.parse(key));
    if (!scope.size) return;
    return paseo.agents.subscribe((update) => {
      try {
        const id = update.kind === "upsert" ? update.agent?.id : update.agentId;
        if (id && scope.has(id)) client.setQueryData<PaseoAgent | null>(["superagent", "agent", hostId, id], update.kind === "upsert" ? update.agent : null);
      } catch (error) { console.warn("[superagent] agent update handler failed", error); }
    });
  }, [paseo, client, hostId, key]);

  const queries = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["superagent", "agent", hostId, id],
      queryFn: async () => (await paseo.agents.ref(id).refresh())?.agent ?? null,
      staleTime: 2000, refetchInterval: 5000, retry: 1,
    })),
  });
  return Object.fromEntries(ids.map((id, i) => [id, { agent: queries[i].data, loading: queries[i].isPending, error: queries[i].isError }]));
}
