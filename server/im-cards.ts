import type { TemplateCard } from "@wecom/aibot-node-sdk";
import { ImCardSubmissionSchema, OTHER_CHOICE_VALUE } from "../shared/model";
import type { ImRequestCard } from "./im-requests";
import { t } from "./i18n";

const plain = (content: string) => ({ tag: "plain_text", content });
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function feishuRequestCard(card: ImRequestCard) {
  const btn = (behavior: "allow" | "deny" | "answer", label: string) => ({
    tag: "button", text: plain(label), type: behavior === "deny" ? "danger" : "primary", value: { superagent: card.deliveryId, behavior },
  });
  const fields = card.questions?.flatMap((q, i) => {
    const name = `q${i + 1}`, required = !q.allowEmpty && !q.allowOther;
    if (q.options.length && !q.multiSelect) {
      const choices = q.options.map(({ label }, idx) => ({ text: plain(label), value: String(idx + 1) }));
      return q.allowOther ? [
        { tag: "select_static" as const, name, required: !q.allowEmpty, placeholder: plain(q.question), options: [...choices, { text: plain(t("chat.requests.otherChoice")), value: OTHER_CHOICE_VALUE }] },
        { tag: "input" as const, name: `${name}_other`, required: false, placeholder: plain(q.placeholder ?? t("chat.requests.otherAnswer")) },
      ] : [{ tag: "select_static" as const, name, required, placeholder: plain(q.question), options: choices }];
    }
    return [{ tag: "input" as const, name, required, label: plain(q.question), placeholder: plain(q.options.length ? t("server.engine.imOptionPlaceholder") : q.placeholder ?? t("chat.requests.writeAnswer")) }];
  });
  const actions = [card.allow ? btn("allow", t("chat.requests.allow")) : null, card.deny ? btn("deny", t("chat.requests.deny")) : null].filter(Boolean);
  if (!fields && !actions.length) return undefined;
  return {
    header: { title: plain(card.title), template: "blue" },
    elements: [
      { tag: "div", text: plain(card.text) },
      fields ? { tag: "form", name: "worker_question", elements: [...fields, { ...btn("answer", t("chat.requests.submitAnswer")), name: "submit", action_type: "form_submit" }] }
        : { tag: "action", actions },
    ],
  };
}

export function readFeishuRequestAction(data: unknown) {
  const ev = rec(rec(data).event ?? data), action = rec(ev.action), val = rec(action.value), ctx = rec(ev.context);
  const fields = Object.fromEntries(Object.entries(rec(action.form_value)).filter(([k]) => /^q[1-9]\d*(?:_other)?$/.test(k)));
  const parsed = ImCardSubmissionSchema.safeParse({ deliveryId: val.superagent, behavior: val.behavior, ...(val.behavior === "answer" ? { fields } : {}) });
  const senderId = rec(ev.operator).open_id, chatId = ctx.open_chat_id ?? ev.open_chat_id, messageId = ctx.open_message_id ?? ev.open_message_id;
  if (!parsed.success || typeof senderId !== "string" || !senderId || typeof chatId !== "string" || !chatId) return null;
  return { senderId, chatId, messageId: typeof messageId === "string" ? messageId : null, submission: parsed.data };
}

export function wecomRequestCard(card: ImRequestCard): TemplateCard | undefined {
  const base = { task_id: card.deliveryId, main_title: { title: card.title }, quote_area: { type: 0 as const, quote_text: card.text } };
  const qs = card.questions;
  if (!qs) {
    const buttons = [card.allow ? { key: "allow", text: t("chat.requests.allow") } : null, card.deny ? { key: "deny", text: t("chat.requests.deny") } : null].filter((b) => b !== null);
    return buttons.length ? { ...base, card_type: "button_interaction", button_list: buttons } : undefined;
  }
  if (qs.some((q) => !q.options.length || q.allowOther || q.allowEmpty)) return undefined;
  const opts = (i: number) => qs[i].options.map(({ label }, idx) => ({ id: String(idx + 1), text: label }));
  const submit_button = { key: "answer", text: t("chat.requests.submitAnswer") };
  if (qs.length === 1 && qs[0].options.length <= 20) return { ...base, card_type: "vote_interaction", checkbox: { question_key: "q1", mode: qs[0].multiSelect ? 1 : 0, option_list: opts(0) }, submit_button };
  if (qs.length > 3 || qs.some((q) => q.multiSelect || q.options.length > 10)) return undefined;
  return { ...base, card_type: "multiple_interaction", select_list: qs.map((q, i) => ({ question_key: `q${i + 1}`, title: q.question, option_list: opts(i) })), submit_button };
}

export function readWecomRequestAction(data: unknown) {
  const frame = rec(data), ev = rec(frame.event), card = rec(ev.template_card_event ?? ev);
  const items = rec(card.selected_items).selected_item;
  const selections = Object.fromEntries(Array.isArray(items) ? items.map((v) => { const it = rec(v); return [it.question_key, rec(it.option_ids).option_id]; }) : []);
  const parsed = ImCardSubmissionSchema.safeParse({ deliveryId: card.task_id, behavior: card.event_key, ...(card.event_key === "answer" ? { selections } : {}) });
  const senderId = rec(frame.from).userid, group = frame.chattype === "group", chatId = group ? frame.chatid : senderId;
  if (!parsed.success || typeof senderId !== "string" || !senderId || typeof chatId !== "string" || !chatId) return null;
  return { senderId, chatId, group, submission: parsed.data };
}
