import { cutAtWord } from "@agenteschat/adapters/redact";
import {
  type Actor,
  ApiError,
  type CallRecapCard,
  type CallRecapItem,
  type Message,
  useApi,
  useMakeRecapTasks,
} from "@agenteschat/client";
import { memberNamed, recapStepsLeft } from "@agenteschat/client/lib/call-card";
import { errorText, noAnswer } from "@agenteschat/client/lib/errors";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { dateOnly, dueLabel, joinNames, toYmd } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Locked,
  modKey,
  overLimit,
  Textarea,
  useSelection,
} from "@agenteschat/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { PickRow } from "@/components/PickRow";
import { useTextLimit } from "@/hooks/useTextLimit";
import { useToast } from "@/lib/toast";
import { AssigneesField } from "@/pages/IssueAssignees";
import { AgentStartsNote, DueDate, useStartPickedAgent } from "@/pages/NewTaskParts";

/** A task's title, as New task's route takes it. */
const TITLE_MAX = 300;

/** What a step's task will hold: what the recap proposes, until somebody writes over it. */
interface Draft {
  title: string;
  description: string;
  assignees: Actor[];
  dueDate: string | null;
}

const without = <T,>(all: Record<string, T>, ids: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(all).filter(([id]) => !ids.has(id)));

/**
 * "Create tasks" on a call's recap: the steps with no task yet, none ticked, each edited where it stands (what, who, by
 * when). Nothing is made before its button, which counts. With one step left its fields open at once, with no boxes.
 * The list is the card's as it is now: a step that gets its task elsewhere leaves it, or, once somebody wrote in it
 * here, stays to be read and copied until the dialog closes.
 */
export function RecapTasksDialog({
  card,
  message,
  onClose,
}: {
  card: CallRecapCard;
  message: Pick<Message, "id" | "channelId">;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const { dir } = useActors();
  const make = useMakeRecapTasks(org.id, message);
  const startAgent = useStartPickedAgent();
  const limit = useTextLimit(FIELD_LIMITS.issueDescription);
  const allId = useId();
  const list = useRef<HTMLUListElement>(null);
  const [edits, setEdits] = useState<Record<string, Partial<Draft>>>({});
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** Why each step of the last press has no task. */
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const left = useMemo(() => recapStepsLeft(card), [card]);
  // The one step it opened on, whatever comes back to the card meanwhile.
  const [single] = useState(left.length === 1 ? (left[0]?.id ?? null) : null);
  // While it sends, the list stays as it was pressed: the card's own news would take its rows away one by one.
  const [sending, setSending] = useState<CallRecapItem[] | null>(null);
  const steps =
    sending ??
    card.actionItems.filter(
      (step) =>
        (single === null || step.id === single) &&
        (left.includes(step) || (step.taskNumber !== null && (edits[step.id] || editing.has(step.id)))),
    );
  const open = steps.filter((step) => step.taskNumber === null);
  const picks = useSelection(open.map((step) => step.id));
  const edited = (id: string, isOpen: boolean) => {
    setEditing((was) => new Set(isOpen ? [...was, id] : [...was].filter((other) => other !== id)));
    setClosed(isOpen ? null : id);
  };

  /** What the recap says of a step. `said`: who took it on, where no member can be proposed by that name. */
  const proposed = (step: CallRecapItem): Draft & { said: string } => {
    const member = step.ownerName ? memberNamed(dir.members, step.ownerName) : null;
    const owner: Actor | null = step.owner
      ? { type: step.owner.kind, id: step.owner.id }
      : member && { type: "person", id: member.userId };
    const here = owner && (owner.type === "agent" ? dir.agentById : dir.memberById).has(owner.id);
    const said = step.ownerName && !here ? t("callRecap.tookOn", { name: step.ownerName }) : "";
    return {
      title: cutAtWord(step.text, TITLE_MAX),
      // A step too long for a title keeps all its words.
      description: [step.text.length > TITLE_MAX ? step.text : "", said].filter(Boolean).join("\n\n"),
      assignees: owner && here ? [owner] : [],
      dueDate: step.due && toYmd(dateOnly(step.due)) === step.due ? step.due : null,
      said,
    };
  };
  const draftOf = (step: CallRecapItem) => ({ ...proposed(step), ...edits[step.id] });
  const edit = (id: string, patch: Partial<Draft>) => setEdits((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  const chosen = single === null ? open.filter((step) => picks.has(step.id)) : open;
  const ready = chosen.length > 0 && !chosen.some((step) => overLimit(draftOf(step).description, limit));

  /** The agents picked for steps whose request got no answer: made or not, nobody asked them to start. */
  const unasked = useRef(new Map<string, { id: string; name: string }>());
  /** Of the steps shown here, the ones that have a task by now, made by another press or by one whose answer was lost. */
  const sayTaken = (taken: CallRecapItem[], now: CallRecapCard) => {
    const numberOf = (id: string) => now.actionItems.find((item) => item.id === id)?.taskNumber;
    const quiet = taken.filter(({ id }) => {
      const agent = unasked.current.get(id);
      const number = numberOf(id);
      if (!agent || !number) return true;
      unasked.current.delete(id);
      const ask = () =>
        api.issues.get(org.id, number).then(
          (task) => startAgent(task, agent, true),
          (error: unknown) => toast.show(errorText(t, error, i18n.language), "error"),
        );
      toast.show(t("issues.form.notStarted", { number, ...agentGrammar(agent.name) }), "error", {
        label: t("issues.form.askAgain"),
        run: () => void ask(),
      });
      return false;
    });
    const [only] = quiet;
    if (!only) return;
    const number = quiet.length === 1 && numberOf(only.id);
    toast.show(number ? t("callRecap.takenOne", { number }) : t("callRecap.taken", { count: quiet.length }), "neutral");
  };

  const had = useRef(open);
  useEffect(() => {
    if (sending) return;
    const gone = had.current.filter(({ id }) => !open.some((step) => step.id === id));
    had.current = open;
    if (steps.length > 0)
      return sayTaken(
        gone.filter(({ id }) => unasked.current.has(id)),
        card,
      );
    // The last ones got their task elsewhere: nothing is left to choose.
    sayTaken(gone, card);
    onClose();
  });
  useEffect(() => {
    if (Object.keys(reasons).length > 0)
      list.current?.querySelector(".ac-field__error")?.closest("li")?.scrollIntoView({ block: "nearest" });
  }, [reasons]);

  const send = async () => {
    // The first agent picked starts on the task once it exists, as in New task; the others only have it.
    const picked = new Map(
      chosen.map((step) => {
        const { title, description, assignees, dueDate } = draftOf(step);
        const agent = assignees.find((a) => a.type === "agent");
        const starter = agent && { id: agent.id, name: dir.authorName(agent) };
        return [step.id, { title, description, dueDate, starter, others: assignees.filter((a) => a !== agent) }];
      }),
    );
    setSending(steps);
    setFailure(null);
    setReasons({});
    try {
      const { made, failed, ...now } = await make.mutateAsync({
        callId: card.callId,
        items: [...picked].map(([id, { title, description, others, dueDate }]) => ({
          id,
          // Emptied, it is the step's own words.
          ...(title.trim() ? { title: title.trim() } : {}),
          description: description.trim(),
          assignees: others,
          dueDate,
        })),
      });
      for (const { id, issueId, number } of made) {
        const { starter, others = [] } = picked.get(id) ?? {};
        unasked.current.delete(id);
        if (starter) startAgent({ id: issueId, number, assignees: others }, starter);
      }
      const why = Object.fromEntries(
        failed.map(({ id, code }) => [id, errorText(t, new ApiError(400, code, ""), i18n.language)]),
      );
      const done = new Set(made.map(({ id }) => id));
      const rest = chosen.filter(({ id }) => !done.has(id) && !why[id]);
      const taken = rest.filter(({ id }) => now.actionItems.some((item) => item.id === id && item.taskNumber !== null));
      for (const { id } of rest) if (!taken.some((step) => step.id === id)) why[id] = t("callRecap.beingMade");
      // One with something written stays in the list, which says it has its task.
      sayTaken(
        taken.filter(({ id }) => !edits[id] || unasked.current.has(id)),
        now,
      );
      const count = Object.keys(why).length;
      if (count === 0 && !taken.some(({ id }) => edits[id])) return onClose();
      setEdits((all) => without(all, done));
      setEditing((was) => new Set([...was].filter((id) => !done.has(id))));
      setReasons(why);
      if (count > 0) setFailure(t("callRecap.notMade", { count }));
    } catch (error) {
      if (noAnswer(error)) for (const [id, { starter }] of picked) if (starter) unasked.current.set(id, starter);
      setFailure(errorText(t, error, i18n.language));
    } finally {
      setSending(null);
    }
  };
  const submit = () => {
    if (ready && !sending) void send();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // Not from a dialog opened over this one, whose keys React passes up here.
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || !e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    submit();
  };

  const fields = (step: CallRecapItem) => {
    const draft = draftOf(step);
    const starter = draft.assignees.find((a) => a.type === "agent");
    const agent = starter && dir.agentById.get(starter.id);
    const readOnly = step.taskNumber !== null;
    return (
      <div className="pick-row__form ac-form">
        <Field label={t("issues.form.title")}>
          <Textarea
            autoGrow
            autoFocus
            rows={1}
            value={draft.title}
            placeholder={proposed(step).title}
            maxLength={TITLE_MAX}
            readOnly={readOnly}
            onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            onChange={(e) => edit(step.id, { title: e.target.value.replace(/\n+/g, " ") })}
          />
        </Field>
        <Field label={t("issues.description")}>
          <Textarea
            autoGrow
            rows={3}
            value={draft.description}
            limit={limit}
            readOnly={readOnly}
            onChange={(e) => edit(step.id, { description: e.target.value })}
          />
        </Field>
        {!readOnly && (
          <div className="ac-props">
            <AssigneesField value={draft.assignees} onChange={(assignees) => edit(step.id, { assignees })} />
            <DueDate value={draft.dueDate} onChange={(dueDate) => edit(step.id, { dueDate })} />
          </div>
        )}
        {agent && !readOnly && <AgentStartsNote agent={agent} />}
      </div>
    );
  };
  /** Under a step's words, what its task will hold besides them, or why it has none. */
  const lineOf = (step: CallRecapItem): ReactNode => {
    if (step.taskNumber !== null)
      return <span role="alert">{t("callRecap.takenOne", { number: step.taskNumber })}</span>;
    const draft = draftOf(step);
    const starter = draft.assignees.find((a) => a.type === "agent");
    const names = draft.assignees.filter((a) => a !== starter).map((a) => dir.authorName(a));
    // Open, its fields say it.
    const holds =
      !editing.has(step.id) &&
      [
        names.length > 0 && joinNames(names, t),
        draft.said && draft.description.includes(draft.said) && draft.said,
        draft.dueDate && t("callRecap.due", { date: dueLabel(t, i18n.language, draft.dueDate) }),
        starter && t("issues.form.agentStarts", agentGrammar(dir.authorName(starter))),
      ]
        .filter(Boolean)
        .join(" · ");
    if (!reasons[step.id]) return holds;
    return (
      <>
        {holds}
        <span className="ac-field__error recap-tasks__why">{reasons[step.id]}</span>
      </>
    );
  };
  const [only] = steps;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !sending && onClose()}
      title={t(single === null ? "callRecap.makeTasks" : "issues.form.create")}
      closeLabel={t("common.close")}
      closeDisabled={sending !== null}
      unsaved={steps.some((step) => edits[step.id])}
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={onKeyDown}
      >
        <Locked when={sending !== null}>
          <DialogBody>
            {single !== null ? (
              only && (
                <>
                  {only.taskNumber !== null && <p className="muted small">{lineOf(only)}</p>}
                  {fields(only)}
                </>
              )
            ) : (
              <ul ref={list} className="pick-rows recap-tasks">
                <li className="pick-row">
                  <span className="pick-row__box">
                    <Checkbox
                      id={allId}
                      checked={picks.all}
                      disabled={open.length === 0}
                      onCheckedChange={picks.toggleAll}
                    />
                  </span>
                  <label htmlFor={allId} className="pick-row__text">
                    {t("wiki.bulk.selectAll")}
                  </label>
                </li>
                {steps.map((step) => {
                  const isEditing = editing.has(step.id);
                  const words = proposed(step).title;
                  // Over its open fields, the step's own words: the title being written is in the first one.
                  const title = isEditing ? words : draftOf(step).title.trim() || words;
                  return (
                    <PickRow
                      key={step.id}
                      title={title}
                      label={title}
                      line={lineOf(step)}
                      on={picks.has(step.id)}
                      disabled={step.taskNumber !== null}
                      onToggle={(on) => picks.toggle(step.id, on)}
                      end={
                        isEditing ? (
                          <Button
                            key="done"
                            size="sm"
                            variant="ghost"
                            icon="check"
                            className="pick-row__end"
                            onClick={() => edited(step.id, false)}
                          >
                            {t("agentPackage.done")}
                          </Button>
                        ) : (
                          step.taskNumber === null && (
                            <Button
                              key="edit"
                              size="sm"
                              variant="ghost"
                              icon="edit"
                              className="pick-row__end"
                              aria-label={t("vault.access.editOf", { what: title })}
                              // Back from its fields, the keyboard goes on from here.
                              autoFocus={closed === step.id}
                              onClick={() => {
                                picks.toggle(step.id, true);
                                edited(step.id, true);
                              }}
                            >
                              {t("agentPackage.edit")}
                            </Button>
                          )
                        )
                      }
                    >
                      {isEditing && fields(step)}
                    </PickRow>
                  );
                })}
              </ul>
            )}
          </DialogBody>
        </Locked>
        <DialogFooter
          note={
            failure && (
              <span className="ac-field__error" role="alert">
                {single !== null && reasons[single]
                  ? t("common.joinSentences", { a: failure, b: reasons[single] })
                  : failure}
              </span>
            )
          }
        >
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" kbd={[modKey(), "↵"]} disabled={!ready} loading={sending !== null}>
            {single !== null
              ? t("issues.form.create")
              : chosen.length > 0
                ? t("callRecap.createCount", { count: chosen.length })
                : t("callRecap.makeTasks")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
