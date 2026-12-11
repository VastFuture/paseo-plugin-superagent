import { OTHER_CHOICE_VALUE, type ImCardSubmission } from "../shared/model";
import { buildWorkerQuestionAnswers, type WorkerQuestion, type WorkerQuestionAnswer } from "../shared/worker-questions";
import { t } from "./i18n";

export interface ImRequestCard { deliveryId: string; title: string; text: string; questions?: WorkerQuestion[]; allow?: boolean; deny?: boolean }

const ANSWER = /^(?:@\S+\s+)*[/／]answer(?=\s|$)(?:\s+([0-9a-f]{6})(?=\s|$))?\s*([\s\S]*)$/i;
export function parseImAnswerCommand(text: string): { code: string; text: string } | null {
  const m = ANSWER.exec(text.trim());
  return m ? { code: m[1]?.toLowerCase() ?? "", text: m[2] } : null;
}

export function imQuestionNotice(title: string, code: string, questions: WorkerQuestion[]): string {
  const list = questions.map((q, i) => [
    `${i + 1}. ${q.question}${q.multiSelect ? ` (${t("chat.requests.multiSelect")})` : ""}`,
    ...q.options.map(({ label, description }, j) => `   ${j + 1}) ${label}${description ? ` — ${description}` : ""}`),
  ].join("\n")).join("\n");
  return `${t("server.engine.imQuestion", { title, code })}\n${list}\n\n${t("server.engine.imAnswerInstructions", { code })}`;
}

export function parseImQuestionAnswers(
  questions: WorkerQuestion[],
  sub: Pick<ImCardSubmission, "text" | "selections" | "fields">,
): WorkerQuestionAnswer[] | null {
  const values = new Map<number, string>();
  if (sub.selections || sub.fields) {
    for (const [k, v] of Object.entries(sub.selections ?? sub.fields ?? {})) {
      if (/^q[1-9]\d*$/.test(k)) values.set(Number(k.slice(1)), typeof v === "string" ? v : v.join(","));
    }
    if (!sub.selections && sub.fields) {
      for (const [k, v] of Object.entries(sub.fields)) {
        const m = /^q([1-9]\d*)_other$/.exec(k);
        if (!m || typeof v !== "string" || !v.trim()) continue;
        const idx = Number(m[1]), cur = values.get(idx)?.trim() ?? "", custom = v.trim();
        values.set(idx, !cur || cur === OTHER_CHOICE_VALUE ? `+${custom}` : `${cur}+${custom}`);
      }
    }
  } else if (questions.length === 1) {
    values.set(1, questions[0].options.length ? (sub.text ?? "").replace(/^1[:：]\s*/, "") : (sub.text ?? ""));
  } else {
    for (const line of (sub.text ?? "").split(/\r?\n/)) {
      if (!line.trim()) continue;
      const m = /^\s*([1-9]\d*)\s*[:：]\s*(.*)$/.exec(line);
      if (!m || values.has(Number(m[1]))) return null;
      values.set(Number(m[1]), m[2]);
    }
  }
  if ([...values.keys()].some((i) => i < 1 || i > questions.length)) return null;
  const answers: WorkerQuestionAnswer[] = [];
  for (const [i, q] of questions.entries()) {
    const raw = values.get(i + 1)?.trim() ?? "";
    const ans = { header: q.header, selections: [] as string[], text: "" };
    if (!q.options.length) ans.text = raw;
    else {
      const plus = raw.indexOf("+"), choice = (plus < 0 ? raw : raw.slice(0, plus)).trim();
      ans.text = plus < 0 ? "" : raw.slice(plus + 1).trim();
      if (choice) {
        for (const v of choice.split(/[,，、]/).map((s) => s.trim())) {
          const opt = /^\d+$/.test(v) ? q.options[Number(v) - 1] : q.options.find(({ label }) => label === v);
          if (!opt) return null;
          ans.selections.push(opt.label);
        }
      }
    }
    if (ans.text.length > 16000) return null;
    answers.push(ans);
  }
  return buildWorkerQuestionAnswers(questions, answers) ? answers : null;
}
