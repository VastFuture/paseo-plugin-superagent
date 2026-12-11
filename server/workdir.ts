import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export type WorkerIsolation = "worktree" | "shared";
export interface WorkingDirProbe {
  isDirectory(path: string): Promise<boolean>;
  isFile(path: string): Promise<boolean>;
  isGitWorkTree(path: string): Promise<boolean | null>;
}

export const nodeWorkingDirProbe: WorkingDirProbe = {
  isDirectory: (p) => stat(p).then((s) => s.isDirectory(), () => false),
  isFile: (p) => stat(p).then((s) => s.isFile(), () => false),
  isGitWorkTree: (p) => new Promise((resolve) => {
    execFile("git", ["-C", p, "rev-parse", "--is-inside-work-tree"], { timeout: 10_000 }, (err, stdout) => {
      if (!err) return resolve(stdout.trim() === "true");
      resolve((err as NodeJS.ErrnoException).code === "ENOENT" || err.killed ? null : false);
    });
  }),
};

export async function inspectWorkingDir(workingDir: string, isolation: WorkerIsolation, probe = nodeWorkingDirProbe): Promise<string | null> {
  if (!workingDir) return "worker working directory is not configured";
  if (!isAbsolute(workingDir)) return `worker working directory ${workingDir} is not an absolute path`;
  if (!(await probe.isDirectory(workingDir))) return `worker working directory ${workingDir} does not exist or is not a directory`;
  if (isolation === "worktree" && (await probe.isGitWorkTree(workingDir)) === false) {
    return `worker working directory ${workingDir} is not a git repository, but workerIsolation=worktree needs one to create per-ticket worktrees; point the working directory at a git repository or switch Worker isolation to shared`;
  }
  return null;
}

export const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export async function findInstructionFiles(workingDir: string, probe = nodeWorkingDirProbe): Promise<string[]> {
  if (!workingDir) return [];
  const found: string[] = [];
  for (const name of INSTRUCTION_FILES) if (await probe.isFile(join(workingDir, name))) found.push(name);
  return found;
}
