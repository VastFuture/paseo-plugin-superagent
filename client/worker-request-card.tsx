import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { canRespondToWorkerPermission, type SuperagentSnapshot, type Ticket, type WorkerRequest } from "../shared/model";
import { superagentRespondToPermissionRpc } from "../shared/rpc";
import {
  buildWorkerQuestionAnswers, MAX_QUESTION_ANSWER_LENGTH, parseWorkerQuestions, workerQuestionHasTextInput,
  type WorkerQuestion, type WorkerQuestionAnswer,
} from "../shared/worker-questions";
import { useT } from "./i18n";
import { STATE_QUERY_KEY } from "./query";
import { Button, cardSurface, HAIRLINE, radius, space, TextButton, TYPE, type Theme } from "./ui";

const str = (v: unknown) => (typeof v === "string" ? v.trim() || undefined : undefined);

export function WorkerRequestCard({ hostId, threadId, ticket, agentId, request, theme, navigation, onInspectWorker }: {
  hostId: string; threadId: string; ticket: Ticket; agentId: string; request: WorkerRequest;
  theme: Theme; navigation: PluginScreenProps["navigation"]; onInspectWorker?(agentId: string, title: string): void;
}) {
  const t = useT();
  const respond = useRpc(superagentRespondToPermissionRpc);
  const toast = useToast();
  const queryClient = useQueryClient();
  const stateQuery = { queryKey: [...STATE_QUERY_KEY, hostId] };
  const mutation = useMutation({
    mutationFn: async (decision: { behavior: "allow" | "deny" } | { behavior: "answer"; answers: WorkerQuestionAnswer[] }) => {
      const res = await respond({ threadId, ticketId: ticket.id, agentId, requestId: request.id, ...decision });
      if (!res.ok) throw new Error(res.error ?? t("chat.requests.responseFailed"));
    },
    onSuccess: async () => {
      await queryClient.cancelQueries(stateQuery);
      queryClient.setQueriesData<SuperagentSnapshot>(stateQuery, (state) => state && {
        ...state,
        tickets: state.tickets.map((cur) => cur.id === ticket.id && cur.workerAgentId === agentId
          ? { ...cur, pendingRequests: cur.pendingRequests?.filter((item) => item.id !== request.id) ?? [] } : cur),
      });
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => { void queryClient.invalidateQueries(stateQuery); },
  });
  const [expanded, setExpanded] = useState(false);
  const question = request.kind === "question";
  const form = question ? parseWorkerQuestions(request.input) : null;
  const input = request.input as { questions?: { question?: unknown }[]; plan?: unknown } | undefined;
  const metadata = request.metadata as { planText?: unknown } | undefined;
  const summary = (question ? str(input?.questions?.[0]?.question) : undefined) ?? str(request.title) ?? str(request.description) ?? request.name;
  const description = str(request.description);
  const detail = question ? null : str(metadata?.planText) ?? str(input?.plan) ?? JSON.stringify(request.input ?? request.detail ?? null, null, 2);
  const hasDetail = detail !== null && detail !== "null" && detail !== "{}";
  const canAllow = canRespondToWorkerPermission(request, "allow");
  const canDeny = canRespondToWorkerPermission(request, "deny");
  const { colors } = theme;
  return (
    <View testID={question ? "worker-question-card" : undefined} style={{ ...cardSurface(theme), gap: space.sm, padding: space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Icon name={question ? "CircleHelp" : "Shield"} size={16} color={colors.statusWarning} />
        <Text style={{ flex: 1, color: colors.foreground, fontSize: TYPE.body.size, lineHeight: TYPE.body.lineHeight, fontWeight: "600" }}>
          {t(question ? "chat.requests.question" : "chat.requests.permission", { title: ticket.title })}
        </Text>
      </View>
      {form ? <WorkerQuestionFields questions={form.questions} theme={theme} pending={mutation.isPending} onSubmit={(answers) => mutation.mutate({ behavior: "answer", answers })} />
        : <Text selectable numberOfLines={question ? 3 : undefined} style={{ color: colors.foreground, fontSize: TYPE.body.size, lineHeight: TYPE.body.lineHeight }}>{summary}</Text>}
      {!question && description && description !== summary ? <Text selectable style={{ color: colors.foregroundMuted, fontSize: TYPE.body.size, lineHeight: TYPE.body.lineHeight }}>{description}</Text> : null}
      {hasDetail ? (
        <View style={{ alignItems: "flex-start", gap: space.xs }}>
          <Text selectable numberOfLines={expanded ? undefined : 4} style={{ color: colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{detail}</Text>
          <TextButton theme={theme} label={t(expanded ? "chat.collapse" : "chat.requests.details")} onPress={() => setExpanded(!expanded)} />
        </View>
      ) : null}
      {!question && (!canAllow || !canDeny) ? <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{t("chat.requests.chooseInWorker")}</Text> : null}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
        {canAllow ? <Button theme={theme} label={t("chat.requests.allow")} disabled={mutation.isPending} onPress={() => mutation.mutate({ behavior: "allow" })} /> : null}
        {canDeny ? <Button theme={theme} label={t("chat.requests.deny")} variant="outline" disabled={mutation.isPending} onPress={() => mutation.mutate({ behavior: "deny" })} /> : null}
        {onInspectWorker ? <Button theme={theme} label={t("chat.requests.inspectWorker")} icon="MessageSquare" variant="ghost" onPress={() => onInspectWorker(agentId, ticket.title)} /> : null}
        {navigation ? <Button theme={theme} label={t(question ? "chat.requests.answerInWorker" : "chat.requests.openWorker")} icon="ExternalLink" variant="ghost" onPress={() => navigation.openAgent({ agentId })} /> : null}
        {mutation.isPending ? <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{t("chat.requests.submitting")}</Text> : null}
      </View>
    </View>
  );
}

type Draft = Pick<WorkerQuestionAnswer, "selections" | "text">;
const EMPTY_DRAFT: Draft = { selections: [], text: "" };

function WorkerQuestionFields({ questions, theme, pending, onSubmit }: { questions: WorkerQuestion[]; theme: Theme; pending: boolean; onSubmit(answers: WorkerQuestionAnswer[]): void }) {
  const t = useT();
  const [draft, setDraft] = useState<{ active: number; fields: Record<number, Draft> }>({ active: 0, fields: {} });
  const index = Math.min(draft.active, questions.length - 1);
  const q = questions[index];
  const answers = questions.map(({ header }, i) => ({ header, ...(draft.fields[i] ?? EMPTY_DRAFT) }));
  const { selections, text } = answers[index];
  const hasNext = index < questions.length - 1;
  const canContinue = buildWorkerQuestionAnswers(hasNext ? [q] : questions, hasNext ? [answers[index]] : answers) !== null;
  const { colors } = theme;
  const body = { color: colors.foreground, fontSize: TYPE.body.size, lineHeight: TYPE.body.lineHeight };
  const caption = { color: colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight };
  const update = (fn: (d: Draft) => Draft) => setDraft((p) => ({ ...p, fields: { ...p.fields, [index]: fn(p.fields[index] ?? EMPTY_DRAFT) } }));
  return (
    <View style={{ gap: space.md }}>
      <View key={q.header} style={{ gap: space.xs }}>
        {questions.length > 1 ? <Text style={caption}>{t("chat.requests.questionProgress", { current: index + 1, count: questions.length })}</Text> : null}
        <Text selectable style={{ ...body, fontWeight: "500" }}>{q.question}</Text>
        {q.multiSelect && q.options.length > 1 ? <Text style={caption}>{t("chat.requests.multiSelect")}</Text> : null}
        {q.options.map(({ label, description }, i) => {
          const checked = selections.includes(label);
          return (
            <Pressable key={i} accessibilityRole={q.multiSelect ? "checkbox" : "radio"} aria-checked={checked} accessibilityState={{ checked, disabled: pending }} disabled={pending}
              onPress={() => update((d) => ({
                selections: q.multiSelect ? (d.selections.includes(label) ? d.selections.filter((s) => s !== label) : [...d.selections, label]) : [label],
                text: q.multiSelect ? d.text : "",
              }))}
              style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.sm, paddingVertical: space.xs,
                borderRadius: radius.chip, borderWidth: HAIRLINE, borderColor: checked ? colors.accent : colors.border, backgroundColor: checked ? colors.surface2 : colors.surface0 }}>
              <Icon name={checked ? "Check" : q.multiSelect ? "Square" : "Circle"} size={16} color={checked ? colors.accent : colors.foregroundMuted} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={body}>{label}</Text>
                {description ? <Text style={caption}>{description}</Text> : null}
              </View>
            </Pressable>
          );
        })}
        {workerQuestionHasTextInput(q) ? (
          <TextInput accessibilityLabel={q.question} value={text} multiline editable={!pending} maxLength={MAX_QUESTION_ANSWER_LENGTH}
            placeholder={q.placeholder ?? t(q.options.length ? "chat.requests.otherAnswer" : "chat.requests.writeAnswer")} placeholderTextColor={colors.foregroundMuted}
            style={{ ...body, fontSize: Math.max(16, body.fontSize), minHeight: 44, padding: space.sm, borderRadius: radius.chip, borderWidth: HAIRLINE, borderColor: colors.border, backgroundColor: colors.surface0 }}
            onChangeText={(v) => update((d) => ({ selections: !q.multiSelect && v.trim() ? [] : d.selections, text: v }))} />
        ) : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {index > 0 ? <Button theme={theme} variant="outline" label={t("chat.requests.previousQuestion")} disabled={pending} onPress={() => setDraft((p) => ({ ...p, active: index - 1 }))} /> : null}
        <Button theme={theme} variant="primary" label={t(hasNext ? "chat.requests.nextQuestion" : "chat.requests.submitAnswer")} disabled={pending || !canContinue}
          onPress={() => hasNext ? setDraft((p) => ({ ...p, active: index + 1 })) : onSubmit(answers)} />
      </View>
    </View>
  );
}
