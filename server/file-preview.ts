import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { FILE_PREVIEW_LIMITS, IMAGE_MIME_TYPES, type FileKind, type FilePreview } from "../shared/file-preview";
import { extensionOf } from "../shared/file-links";
import { t } from "./i18n";

export function expandPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  const expanded = trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : null;
}

export async function readFilePreview(rawPath: string, limits = FILE_PREVIEW_LIMITS): Promise<FilePreview> {
  const path = expandPath(rawPath);
  if (!path) return { kind: "error", path: rawPath, message: t("server.filePreview.absoluteOnly") };
  try {
    const info = await stat(path);
    const modifiedAt = info.mtime.toISOString();
    if (info.isDirectory()) {
      const entries = (await readdir(path, { withFileTypes: true }))
        .map((e) => ({ name: e.name, directory: e.isDirectory() }))
        .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
      return { kind: "directory", path, modifiedAt, entries: entries.slice(0, limits.entries), total: entries.length };
    }
    if (!info.isFile()) return { kind: "error", path, message: t("server.filePreview.notRegular") };
    const mimeType = IMAGE_MIME_TYPES[extensionOf(path)];
    if (mimeType) {
      if (info.size > limits.imageBytes) return { kind: "binary", path, size: info.size, modifiedAt, reason: "too_large" };
      const { bytes } = await readHead(path, limits.imageBytes);
      return { kind: "image", path, size: info.size, modifiedAt, mimeType, base64: bytes.toString("base64") };
    }
    const { bytes, complete } = await readHead(path, limits.textBytes);
    if (bytes.subarray(0, 8000).includes(0)) return { kind: "binary", path, size: info.size, modifiedAt, reason: "binary" };
    const text = (complete ? bytes : bytes.subarray(0, utf8Boundary(bytes))).toString("utf8").replace(/^\uFEFF/, "");
    return { kind: "text", path, size: Math.max(info.size, bytes.length), modifiedAt, text, truncated: !complete };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const message = code === "ENOENT" || code === "ENOTDIR" ? t("server.filePreview.notFound")
      : code === "EACCES" || code === "EPERM" ? t("server.filePreview.noPermission")
      : code === "ELOOP" ? t("server.filePreview.tooManyLinks")
      : error instanceof Error ? error.message : String(error);
    return { kind: "error", path, message };
  }
}

export async function statPaths(paths: readonly string[]): Promise<Record<string, FileKind>> {
  const kinds = await Promise.all(paths.map(async (raw): Promise<FileKind> => {
    const path = expandPath(raw);
    if (!path) return "unknown";
    try {
      const info = await stat(path);
      return info.isDirectory() ? "directory" : info.isFile() ? "file" : "unknown";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unknown";
    }
  }));
  return Object.fromEntries(paths.map((p, i) => [p, kinds[i]]));
}

async function readHead(path: string, limit: number): Promise<{ bytes: Buffer; complete: boolean }> {
  const handle = await open(path, "r");
  try {
    const buf = Buffer.alloc(limit + 1);
    let len = 0;
    while (len < buf.length) {
      const { bytesRead } = await handle.read(buf, len, buf.length - len, len);
      if (bytesRead === 0) break;
      len += bytesRead;
    }
    return { bytes: buf.subarray(0, Math.min(len, limit)), complete: len <= limit };
  } finally {
    await handle.close();
  }
}

function utf8Boundary(bytes: Buffer): number {
  const end = bytes.length;
  for (let back = 1; back <= 4 && end - back >= 0; back++) {
    const b = bytes[end - back];
    if ((b & 0xc0) === 0x80) continue;
    return (b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1) > back ? end - back : end;
  }
  return end;
}
