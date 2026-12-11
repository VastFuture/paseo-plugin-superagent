import { createHash } from "node:crypto";

const APPROVAL_CODE_LENGTH = 6;
const COMMAND = /^(?:@\S+\s+)*[/／](approve|deny)(?=\s|$)\s*(\S*)\s*([\s\S]*)$/i;
const CODE = new RegExp(`^[0-9a-f]{${APPROVAL_CODE_LENGTH}}$`);

export const needsHumanApproval = (request: { kind: string }): boolean => request.kind !== "question";
export const routerMayRespond = (request: { kind: string }, response: { behavior: string }): boolean =>
  !needsHumanApproval(request) || response.behavior === "deny";
export const approvalCode = (ticketId: string, requestId: string): string =>
  createHash("sha256").update(`${ticketId}\0${requestId}`).digest("hex").slice(0, APPROVAL_CODE_LENGTH);

export interface ApprovalCommand {
  behavior: "allow" | "deny";
  code: string;
  message: string | null;
}

export function parseApprovalCommand(text: string): ApprovalCommand | null {
  const m = COMMAND.exec(text.trim());
  if (!m) return null;
  const code = m[2].toLowerCase();
  const valid = CODE.test(code);
  const rest = [valid ? "" : m[2], m[3]].join(" ").trim();
  return { behavior: m[1].toLowerCase() === "approve" ? "allow" : "deny", code: valid ? code : "", message: rest || null };
}

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export function describeRequest(request: { id: string; name: string; kind: string; [key: string]: unknown }): string {
  const title = typeof request.title === "string" ? request.title.trim() : "";
  const desc = typeof request.description === "string" ? request.description.trim() : "";
  const lines = [`${request.kind} · ${request.name}${title && title !== request.name ? ` — ${clip(title, 160)}` : ""}`];
  if (desc && desc !== title) lines.push(clip(desc, 300));
  if (request.input != null) {
    let input: string;
    try { input = JSON.stringify(request.input); } catch { input = String(request.input); }
    if (input && input !== "{}") lines.push(clip(input, 600));
  }
  return lines.join("\n");
}
