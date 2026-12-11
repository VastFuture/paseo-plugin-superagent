import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { resolvePaseoHome } from "./store";

const AccountSchema = z.object({ botId: z.string().min(1), token: z.string().min(1), baseUrl: z.string().url(), userId: z.string().nullish(), savedAt: z.string() });
export type WeixinAccount = z.infer<typeof AccountSchema>;
const CursorSchema = z.object({ botId: z.string(), cursor: z.string() });

const fileOf = (name: string) => path.join(resolvePaseoHome(), "plugin-data", "superagent", "weixin", name);
const readJson = async (file: string): Promise<unknown> => { try { return JSON.parse(await readFile(file, "utf-8")); } catch { return null; } };

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { encoding: "utf-8", mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => {});
}

export async function loadWeixinAccount(): Promise<WeixinAccount | null> {
  const parsed = AccountSchema.safeParse(await readJson(fileOf("account.json")));
  return parsed.success ? parsed.data : null;
}

export async function saveWeixinAccount(account: WeixinAccount): Promise<void> {
  const prev = await loadWeixinAccount();
  await writeJson(fileOf("account.json"), account);
  if (prev && prev.botId !== account.botId) await rm(fileOf("sync.json"), { force: true });
}

export async function clearWeixinAccount(): Promise<void> {
  await rm(fileOf("account.json"), { force: true });
  await rm(fileOf("sync.json"), { force: true });
}

export async function loadWeixinCursor(botId: string): Promise<string> {
  const parsed = CursorSchema.safeParse(await readJson(fileOf("sync.json")));
  return parsed.success && parsed.data.botId === botId ? parsed.data.cursor : "";
}

export const saveWeixinCursor = (botId: string, cursor: string): Promise<void> => writeJson(fileOf("sync.json"), { botId, cursor });
