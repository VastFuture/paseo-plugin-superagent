import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { normalizePiPermissionModes, PI_PERMISSION_MODES_PACKAGE, UNAVAILABLE_PI_PERMISSION_MODES, type PiPermissionModes } from "../shared/pi-modes";

export function resolvePiAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const cfg = env.PI_CODING_AGENT_DIR?.trim();
  if (!cfg) return join(homedir(), ".pi", "agent");
  return cfg === "~" ? homedir() : cfg.startsWith("~/") ? resolve(homedir(), cfg.slice(2)) : resolve(cfg);
}

export const piPermissionModesPath = (agentDir: string): string => join(agentDir, "permission-mode", "permission-mode.json");

export function piPermissionModesInstalled(agentDir: string): boolean {
  try {
    const { packages } = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as { packages?: unknown };
    if (Array.isArray(packages) && packages.some((e) => {
      const s = typeof e === "string" ? e : e && typeof e === "object" && typeof (e as { source?: unknown }).source === "string" ? (e as { source: string }).source : "";
      return s.includes(PI_PERMISSION_MODES_PACKAGE);
    })) return true;
  } catch {}
  return existsSync(join(agentDir, "npm", "node_modules", PI_PERMISSION_MODES_PACKAGE, "package.json"))
    || existsSync(join(agentDir, "node_modules", PI_PERMISSION_MODES_PACKAGE, "package.json"));
}

const warnedConfigs = new Set<string>();

export function readPiPermissionModes(options: { agentDir?: string } = {}): PiPermissionModes {
  const agentDir = options.agentDir ?? resolvePiAgentDir();
  if (!piPermissionModesInstalled(agentDir)) return { ...UNAVAILABLE_PI_PERMISSION_MODES };
  const file = piPermissionModesPath(agentDir);
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (existsSync(file) && !warnedConfigs.has(file)) {
      warnedConfigs.add(file);
      console.warn(`[superagent] could not read pi permission modes at ${file}; using stock modes`, error);
    }
  }
  return { available: true, ...normalizePiPermissionModes(config) };
}
