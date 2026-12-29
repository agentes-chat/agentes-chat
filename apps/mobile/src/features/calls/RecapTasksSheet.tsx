import { cutAtWord } from "@agenteschat/adapters/redact";
import { type CallRecapCard, type CallRecapItem, type Message, useApi, useMakeRecapTasks } from "@agenteschat/client";
import { recapStepsLeft } from "@agenteschat/client/lib/call-card";
import { errorText, noAnswer } from "@agenteschat/client/lib/errors";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  proposedStep,
  STEP_TITLE_MAX,
  type StepDraft,
  stepLine,
  stepSent,
  stepsAnswered,
} from "@agenteschat/client/lib/recap-tasks";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedList, GroupedRow, Locked, SHEET_GAP, SheetFoot, SheetTitle, Text, useToast } from "@/ui";
import { useSheetWay } from "@/ui/tray";
import { TaskDue, TaskWho } from "../issues/TaskFields";
import { useStartAgent } from "../issues/useStartAgent";
import { useHoldWhileBusy } from "../shared/hold-screen";
import { useDirectory, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { overLimit, TextArea } from "../shared/TextArea";
import { TitleArea } from "../shared/TitleArea";
import { type StepChoice, useRecap, useStepChoice } from "./recap-now";

const TITLE_LIMIT = { max: STEP_TITLE_MAX };
const DESCRIPTION_LIMIT = { max: FIELD_LIMITS.issueDescription };

const without = <T,>(all: Readonly<Record<string, T>>, ids: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(all).filter(([id]) => !ids.has(id)));

/** What each step proposes, and what its task will hold: the proposal until somebody writes over it. */
function useDrafts(edits: StepChoice["edits"]) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const proposed = (step: CallRecapItem) => proposedStep(t, step, cutAtWord(step.text, STEP_TITLE_MAX), dir);
  return { proposed, draftOf: (step: CallRecapItem) => ({ ...proposed(step), ...edits[step.id] }) };
}

/**
 * "Create tasks" on a call's recap, the web's `RecapTasksDialog` as a sheet: the steps with no task yet, none ticked,
 * each edited on the sheet's next page (what, who, by when). Nothing is made before its button, which counts. With one
 * step left its fields open at once. Closed, it makes nothing and keeps what was picked and written. The list is the
 * recap's as it is now: a step that gets its task elsewhere leaves it, or, once somebody wrote in it here, stays to be
 * read and copied until the sheet closes.
 */
export function RecapTasksSheet({ callId, message }: { callId: string; message: Pick<Message, "id" | "channelId"> }) {
  const card = useRecap(callId);
  return card ? <Steps card={card} message={message} /> : null;
}

function Steps({ card, message }: { card: CallRecapCard; message: Pick<Message, "id" | "channelId"> }) {
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const { startAt } = useSheetWay();
  const orgId = useOrgId();
  const api = useApi();
  const toast = useToast();
  const dir = useDirectory();
  const make = useMakeRecapTasks(orgId, message);
  const startAgent = useStartAgent();
  const [{ on, edits, why }, setChoice] = useStepChoice(card.callId);
  const { proposed, draftOf } = useDrafts(edits);
  const [failure, setFailure] = useState<string | null>(null);
  const left = recapStepsLeft(card);
  // The one step it opened on, whatever comes back to the recap meanwhile.
  const [single] = useState(left.length === 1 ? (left[0]?.id ?? null) : null);
  // While it sends, the list stays as it was pressed: the recap's own news would take its rows away one by one.
  const [sending, setSending] = useState<CallRecapItem[] | null>(null);
  const through = useHoldWhileBusy(sending !== null);
  const steps =
    sending ??
    card.actionItems
      .filter((step) => (single === null || step.id === single) && (step.taskNumber === null || edits[step.id]))
      // The ones the last press made no task of lead, each with why.
      .sort((a, b) => Number(Boolean(why[b.id])) - Number(Boolean(why[a.id])));
  const open = steps.filter((step) => step.taskNumber === null);
  const chosen = single === null ? open.filter((step) => on.includes(step.id)) : open;
  const all = open.length > 0 && chosen.length === open.length;
  const ready =
    chosen.length > 0 &&
    !chosen.some((step) => {
      const { title, description } = draftOf(step);
      return overLimit(title, TITLE_LIMIT) || overLimit(description, DESCRIPTION_LIMIT);
    });

  /** The agents picked for steps whose request got no answer: made or not, nobody asked them to start. */
  const unasked = useRef(new Map<string, string>());
  /** Of the steps shown here, the ones that have a task by now, made by another press or by one whose answer was lost. */
  const sayTaken = (taken: CallRecapItem[], now: Pick<CallRecapCard, "actionItems">) => {
    const numberOf = (id: string) => now.actionItems.find((item) => item.id === id)?.taskNumber;
    const quiet = taken.filter(({ id }) => {
      const agentId = unasked.current.get(id);
      const number = numberOf(id);
      if (!agentId || !number) return true;
      unasked.current.delete(id);
      const ask = () =>
        api.issues.get(orgId, number).then(
          (task) => startAgent.run(task, agentId, { created: true }, true),
          (error: unknown) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
        );
      toast({
        title: t("issues.form.notStarted", { number, ...agentGrammar(dir.nameOf({ type: "agent", id: agentId })) }),
        icon: "x",
        action: { label: t("issues.form.askAgain"), onPress: () => void ask() },
      });
      return false;
    });
    const [only] = quiet;
    if (!only) return;
    const number = quiet.length === 1 && numberOf(only.id);
    toast({
      title: number ? t("callRecap.takenOne", { number }) : t("callRecap.taken", { count: quiet.length }),
      icon: "issue",
    });
  };

  const done = useRef(false);
  const close = (then?: () => void) => {
    done.current = true;
    sheet.close(then);
  };
  const had = useRef(open);
  useEffect(() => {
    if (sending || done.current) return;
    const gone = had.current.filter(({ id }) => !open.some((step) => step.id === id));
    had.current = open;
    if (steps.length > 0)
      return sayTaken(
        gone.filter(({ id }) => unasked.current.has(id)),
        card,
      );
    // The last ones got their task elsewhere: nothing is left to choose.
    sayTaken(gone, card);
    close();
  });

  const send = async () => {
    const picked = new Map(chosen.map((step) => [step.id, stepSent(step.id, draftOf(step))]));
    setSending(steps);
    setFailure(null);
    setChoice(() => ({ why: {} }));
    try {
      const now = await make.mutateAsync({ callId: card.callId, items: [...picked.values()].map(({ item }) => item) });
      for (const { id } of now.made) unasked.current.delete(id);
      const start = () => {
        for (const { id, issueId, number } of now.made) {
          const { starter, others = [] } = picked.get(id) ?? {};
          if (starter) startAgent.run({ id: issueId, number, assignees: others }, starter.id, { created: true });
        }
      };
      const answer = stepsAnswered(t, chosen, now, i18n.language);
      const { taken } = answer;
      setChoice((was) => ({
        on: was.on.filter((id) => !answer.done.has(id)),
        edits: without(was.edits, answer.done),
        why: answer.why,
      }));
      // One with something written stays in the list, which says it has its task.
      sayTaken(
        taken.filter(({ id }) => !edits[id] || unasked.current.has(id)),
        now,
      );
      const count = Object.keys(answer.why).length;
      if (answer.done.size > 0) successHaptic();
      if (count === 0 && !taken.some(({ id }) => edits[id])) {
        // Once the sheet is gone: an alert over one that is leaving (an agent that can't start) goes with it.
        through(() => close(start));
        // Somewhere else took the app meanwhile, and the sheet with it.
        if (!done.current) start();
        return;
      }
      start();
      setSending(null);
      if (count === 0) return;
      setFailure(t("callRecap.notMade", { count }));
      startAt?.(0);
    } catch (error) {
      if (noAnswer(error)) for (const [id, { starter }] of picked) if (starter) unasked.current.set(id, starter.id);
      setFailure(errorText(t, error, i18n.language));
      setSending(null);
    }
  };

  const title = t(single === null ? "callRecap.makeTasks" : "issues.form.create");
  const [only] = steps;
  return (
    <>
      <SheetTitle title={title} />
      <Locked when={sending !== null} style={styles.body}>
        {single !== null ? (
          only && <StepFields callId={card.callId} step={only} />
        ) : (
          <GroupedList>
            <GroupedRow
              label={t("wiki.bulk.selectAll")}
              checked={all}
              many
              disabled={open.length === 0}
              onPress={() => setChoice(() => ({ on: all ? [] : open.map((step) => step.id) }))}
            />
            {steps.map((step) => {
              const words = draftOf(step).title.trim() || proposed(step).title;
              const edit = () => sheet.push(<StepPage callId={card.callId} stepId={step.id} />);
              // Somebody wrote in it and it got its task elsewhere: only to be read.
              if (step.taskNumber !== null)
                return (
                  <GroupedRow
                    key={step.id}
                    label={words}
                    labelLines={0}
                    sub={t("callRecap.takenOne", { number: step.taskNumber })}
                    subLines={0}
                    faint
                    chevron
                    onPress={edit}
                  />
                );
              const picked = on.includes(step.id);
              const line = stepLine(t, i18n.language, draftOf(step), dir.nameOf);
              return (
                <GroupedRow
                  key={step.id}
                  label={words}
                  labelLines={0}
                  {...(line ? { sub: line } : {})}
                  subLines={0}
                  {...(why[step.id] ? { below: <Wrong>{why[step.id]}</Wrong> } : {})}
                  checked={picked}
                  many
                  onPress={() =>
                    setChoice((was) => ({
                      on: picked ? was.on.filter((id) => id !== step.id) : [...was.on, step.id],
                    }))
                  }
                  buttons={[
                    {
                      icon: "pen",
                      label: t("vault.access.editOf", { what: words }),
                      onPress: () => {
                        setChoice((was) => (was.on.includes(step.id) ? {} : { on: [...was.on, step.id] }));
                        edit();
                      },
                    },
                  ]}
                />
              );
            })}
          </GroupedList>
        )}
      </Locked>
      <SheetFoot>
        <View style={styles.foot}>
          {failure ? <Wrong>{failure}</Wrong> : null}
          <Button
            wide
            wrap
            variant="primary"
            label={single === null && chosen.length > 0 ? t("callRecap.createCount", { count: chosen.length }) : title}
            disabled={!ready}
            loading={sending !== null}
            onPress={() => void send()}
          />
        </View>
      </SheetFoot>
    </>
  );
}

const Wrong = ({ children }: { children: ReactNode }) => (
  <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
    {children}
  </Text>
);

/** A step's own page: every keystroke is kept in the choice, so its one button only goes back. */
function StepPage({ callId, stepId }: { callId: string; stepId: string }) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const step = useRecap(callId)?.actionItems.find((item) => item.id === stepId);
  if (!step) return null;
  return (
    <>
      <SheetTitle title={t("agentPackage.edit")} />
      <View style={styles.body}>
        <StepFields callId={callId} step={step} />
      </View>
      <SheetFoot>
        <Button wide variant="primary" label={t("agentPackage.done")} onPress={sheet.back} />
      </SheetFoot>
    </>
  );
}

/** What a step's task will hold, in New task's own fields. Once it has its task, its words are only read. */
function StepFields({ callId, step }: { callId: string; step: CallRecapItem }) {
  const { t } = useTranslation();
  const [{ edits, why }, setChoice] = useStepChoice(callId);
  const { proposed, draftOf } = useDrafts(edits);
  const draft = draftOf(step);
  const taken = step.taskNumber;
  const edit = (patch: Partial<StepDraft>) =>
    setChoice((was) => ({ edits: { ...was.edits, [step.id]: { ...was.edits[step.id], ...patch } } }));
  return (
    <>
      {taken !== null ? (
        <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
          {t("callRecap.takenOne", { number: taken })}
        </Text>
      ) : why[step.id] ? (
        <Wrong>{why[step.id]}</Wrong>
      ) : null}
      <TitleArea
        title={draft.title}
        onTitle={(title) => edit({ title })}
        placeholder={proposed(step).title}
        accessibilityLabel={t("issues.form.title")}
        limit={TITLE_LIMIT}
        editable={taken === null}
      />
      <TextArea
        value={draft.description}
        onChangeText={(description) => edit({ description })}
        placeholder={t("mobile.issues.form.description")}
        accessibilityLabel={t("mobile.issues.form.description")}
        minHeight={96}
        limit={DESCRIPTION_LIMIT}
        scrollEnabled={false}
        editable={taken === null}
      />
      {taken === null ? (
        <>
          <TaskWho value={draft.assignees} onChange={(assignees) => edit({ assignees })} />
          <GroupedList>
            <TaskDue value={draft.dueDate} onChange={(dueDate) => edit({ dueDate })} />
          </GroupedList>
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: SHEET_GAP },
  foot: { gap: SHEET_GAP },
});
