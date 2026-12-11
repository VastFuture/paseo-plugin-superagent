import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { TICKET_LABEL } from "../shared/model";
import { DISPATCH_MCP_SERVER_NAME, type SuperagentMcpEndpoint } from "./mcp-server";
import { isOrchestrationAgent } from "./workers";

export { DISPATCH_MCP_SERVER_NAME } from "./mcp-server";

const DEFAULT_MCP_PROVIDERS = ["claude", "codex", "opencode", "omp", "copilot"];
const WORKER_MCP_EXTRA_FAMILIES = ["pi"];

export function resolveMcpProviders(configured: string): string[] {
  const list = configured.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : DEFAULT_MCP_PROVIDERS;
}

export const mcpCapableProvider = (provider: string, extraFamilies: readonly string[] = []): boolean => {
  const family = provider.split("/")[0];
  return DEFAULT_MCP_PROVIDERS.includes(family) || extraFamilies.includes(family);
};

export function createSessionOpenTransform(
  resolveEndpoint: () => SuperagentMcpEndpoint | null,
  enabled: () => boolean,
  providers: () => string[],
): (request: PluginSessionOpenRequest) => PluginSessionOpenRequest | undefined {
  return (request) => {
    const endpoint = resolveEndpoint();
    if (!endpoint || request.mcpServers[DISPATCH_MCP_SERVER_NAME]) return undefined;
    const ticketId = request.labels[TICKET_LABEL];
    if (ticketId) {
      if (!mcpCapableProvider(request.provider, [...providers(), ...WORKER_MCP_EXTRA_FAMILIES])) return undefined;
      return { ...request, mcpServers: { ...request.mcpServers, [DISPATCH_MCP_SERVER_NAME]: { type: "http", url: endpoint.workerUrl(ticketId), alwaysLoad: true } } };
    }
    if (!enabled() || isOrchestrationAgent(request.labels) || !providers().includes(request.provider)) return undefined;
    return { ...request, mcpServers: { ...request.mcpServers, [DISPATCH_MCP_SERVER_NAME]: { type: "http", url: endpoint.urlFor(request.agentId), alwaysLoad: true } } };
  };
}

export type OrchestrationPermission = { behavior: "allow" } | { behavior: "deny"; message: string };

export function orchestrationPermission(
  role: "worker" | null,
  request: { name: string; kind: string },
): OrchestrationPermission | null {
  if (role !== "worker") return null;
  return request.kind === "tool" && /(?:^|[^a-z0-9])superagent_(?:unsubscribe|handback)$/i.test(request.name)
    ? { behavior: "allow" } : null;
}
