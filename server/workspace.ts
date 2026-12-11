import type { PaseoApi, PaseoWorkspaceHandle } from "@getpaseo/client";
import { resolve } from "node:path";
import { allTranslations, type MessageKey } from "../shared/i18n";
import { t } from "./i18n";

export function workspaceTitles(key: "labels.workspace.default"): string[] {
  const current = t(key);
  return [current, ...allTranslations(key).filter((title) => title !== current)];
}

export interface SharedWorkspaceLookup {
  handle: PaseoWorkspaceHandle;
  remembered: boolean;
}

export async function ensureSharedWorkspace(
  paseo: PaseoApi,
  rememberedId: string | null | undefined,
  directory: string,
  title: string | readonly string[],
  background = false,
  check: () => void = () => {},
): Promise<SharedWorkspaceLookup> {
  const dir = resolve(directory);
  const titles = typeof title === "string" ? [title] : title;
  if (rememberedId) {
    const handle = paseo.workspaces.ref(rememberedId);
    const desc = await handle.refresh().catch((error) => {
      console.error("[superagent] shared workspace refresh failed", error);
      return null;
    });
    check();
    if (desc && !desc.archivingAt && resolve(desc.workspaceDirectory) === dir && (desc.background === true) === background) {
      return { handle, remembered: true };
    }
  }
  const found = await findWorkspaceByTitle(paseo, titles, dir, background, check);
  check();
  if (found) return { handle: paseo.workspaces.ref(found.id), remembered: false };
  try {
    const handle = await paseo.workspaces.create({ title: titles[0]!, background, source: { kind: "directory", path: dir } });
    return { handle, remembered: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`shared workspace creation failed (directory ${dir}, title "${titles[0]}"): ${message}`, { cause: error });
  }
}

async function findWorkspaceByTitle(
  paseo: PaseoApi,
  titles: readonly string[],
  dir: string,
  background: boolean,
  check: () => void,
): Promise<{ id: string } | null> {
  let cursor: string | undefined;
  try {
    do {
      check();
      const result = await paseo.workspaces.list({ filter: { includeBackground: background }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      check();
      const match = result.entries.find(
        (e) => !e.archivingAt && titles.includes(e.name) && resolve(e.workspaceDirectory) === dir && (e.background === true) === background,
      );
      if (match) return match;
      cursor = result.pageInfo.nextCursor ?? undefined;
    } while (cursor);
  } catch (error) {
    console.error("[superagent] workspace list failed, creating a fresh shared workspace", error);
  }
  return null;
}

export type WorkspaceTitleKey = MessageKey;
