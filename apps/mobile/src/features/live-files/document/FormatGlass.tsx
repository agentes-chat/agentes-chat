import type { DocBlock } from "@agenteschat/live/document";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, StyleSheet, TextInput, type TextInputInstance, View } from "react-native";
import { type DockShape, PressScale, SideScroll, Text, useTheme } from "@/ui";
import { inputText } from "@/ui/Composer";
import { SPACE } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { AgentFace } from "../../shared/Face";
import { GlassDone, GlassTool, GlassTools, TOOLS_H, toolsShape } from "../shared/GlassTools";
import { useKeysGone } from "../shared/useKeysGone";
import { wordsStyle } from "./DocWords";
import { BLOCK_FORMS, type BlockForm, formOf, inForm, toggledList } from "./logic";
import type { Lit, Writing, WritingState } from "./writing";

/** Whom the glass asks about what one is writing. */
export interface FormatAsk {
  agentId: string;
  /** "Ask Flor for a change". */
  label: string;
  onPress: () => void;
}

/**
 * The glass over the keyboard while one writes in a document (ADR 0200, ADR 0339): seven tools for the words in one's
 * hands. "Aa" turns it into everything their block can be, a link into the place for its address, and either back.
 */
export function formatShape({
  writing,
  state: { lit, over },
  block,
  ask,
}: {
  writing: Writing;
  state: WritingState;
  /** The one written in. */
  block: DocBlock;
  ask: FormatAsk | null;
}): DockShape {
  switch (over) {
    case "styles":
      return toolsShape("styles", <Forms writing={writing} block={block} />);
    case "address":
      return toolsShape("link", <Address writing={writing} />);
    case "tools":
      return toolsShape("format", <Tools writing={writing} lit={lit} block={block} ask={ask} />);
  }
}

/** What the tool for the block's style is drawn as, in every language. */
const LETTERS = "Aa";
const FACE = 28;

function Tools({ writing, lit, block, ask }: { writing: Writing; lit: Lit; block: DocBlock; ask: FormatAsk | null }) {
  const { t } = useTranslation();
  const form = formOf(block) ?? "paragraph";
  const numbered = form === "numbers";
  // Code holds words alone.
  const plain = form === "code";
  return (
    <GlassTools>
      <GlassTool label={`${t("mobile.live.doc.style")}, ${t(FORMS[form])}`} onPress={() => writing.styles(true)}>
        <Text variant="title" maxFontSizeMultiplier={1}>
          {LETTERS}
        </Text>
      </GlassTool>
      <GlassTool
        icon="bold"
        label={t("mobile.live.doc.bold")}
        on={lit.bold}
        disabled={plain}
        onPress={() => writing.toggle("bold")}
      />
      <GlassTool
        icon="italic"
        label={t("mobile.live.doc.italic")}
        on={lit.italic}
        disabled={plain}
        onPress={() => writing.toggle("italic")}
      />
      <GlassTool
        icon={numbered ? "numberedList" : "bulletList"}
        label={t(numbered ? FORMS.numbers : FORMS.bullets)}
        on={numbered || form === "bullets"}
        onPress={() => writing.restyle((b) => toggledList(b, numbered ? "ordered" : "bullet"))}
      />
      <GlassTool icon="link" label={t("mobile.live.doc.link")} on={lit.link} disabled={plain} onPress={writing.link} />
      {ask ? (
        <GlassTool label={ask.label} onPress={ask.onPress}>
          <AgentFace agentId={ask.agentId} size={FACE} live={false} />
        </GlassTool>
      ) : null}
      <GlassDone label={t("mobile.common.done")} onPress={() => Keyboard.dismiss()} />
    </GlassTools>
  );
}

const FORMS = {
  paragraph: "mobile.live.doc.styles.paragraph",
  h1: "mobile.live.doc.styles.h1",
  h2: "mobile.live.doc.styles.h2",
  h3: "mobile.live.doc.styles.h3",
  bullets: "mobile.live.doc.bullets",
  numbers: "mobile.live.doc.numbers",
  quote: "mobile.live.doc.styles.quote",
  code: "mobile.live.doc.styles.code",
} as const satisfies Record<BlockForm, string>;

/** Each form's words at the size a page has them. */
const SIZE = { app: 1, system: 1 };
const BLANK: DocBlock = { type: "paragraph", runs: [] };

/** Everything the block can be, each word in the look it gives, the one it is on a plate. */
function Forms({ writing, block }: { writing: Writing; block: DocBlock }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const now = formOf(block);
  const [at, setAt] = useState<{ x: number; width: number }>();
  return (
    <GlassTools>
      <GlassTool icon="left" label={t("mobile.common.back")} onPress={() => writing.styles(false)} />
      <SideScroll
        fade={null}
        reveal={at}
        keyboardShouldPersistTaps="always"
        style={styles.forms}
        contentContainerStyle={styles.formsIn}
      >
        {BLOCK_FORMS.map((form) => {
          const on = form === now;
          return (
            <View
              key={form}
              onLayout={({ nativeEvent: { layout } }) => {
                if (on) setAt({ x: layout.x, width: layout.width });
              }}
            >
              <PressScale
                haptic={false}
                onPress={() => writing.restyle((b) => inForm(b, form))}
                accessibilityRole="button"
                accessibilityLabel={t(FORMS[form])}
                accessibilityState={{ selected: on }}
                hitSlop={FORM_SLOP}
                style={[styles.form, on ? { backgroundColor: c.tonal } : null]}
                contentStyle={styles.formIn}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={CHROME_MAX_SCALE}
                  style={[wordsStyle(inForm(BLANK, form), c, SIZE).style, { color: c.ink }]}
                >
                  {t(FORMS[form])}
                </Text>
              </PressScale>
            </View>
          );
        })}
      </SideScroll>
    </GlassTools>
  );
}

/** The place for a link's address. */
function Address({ writing }: { writing: Writing }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const input = useRef<TextInputInstance>(null);
  const [typed, setTyped] = useState("");
  const put = () => writing.address(typed);
  useKeysGone(() => input.current?.blur());
  return (
    <GlassTools>
      <GlassTool icon="x" label={t("mobile.common.cancel")} onPress={() => writing.address(null)} />
      <TextInput
        ref={input}
        autoFocus
        value={typed}
        onChangeText={setTyped}
        onSubmitEditing={put}
        // It keeps the keyboard, which goes back to the words once the address is one.
        submitBehavior="submit"
        onBlur={() => writing.left(null)}
        keyboardType="url"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        placeholder={t("mobile.live.doc.linkPlaceholder")}
        placeholderTextColor={c.faint}
        accessibilityLabel={t("mobile.live.doc.link")}
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        style={[inputText, styles.address, { color: c.ink }]}
      />
      <GlassDone label={t("mobile.live.doc.linkApply")} onPress={put} />
    </GlassTools>
  );
}

const FORM = 38;
const FORM_SLOP = { top: (TOOLS_H - FORM) / 2, bottom: (TOOLS_H - FORM) / 2 };
const styles = StyleSheet.create({
  // To the glass's own end, which its round corner cuts. Each part said: a strip's own `flexGrow` wins over a `flex`.
  forms: { flexGrow: 1, flexShrink: 1, flexBasis: 0, marginEnd: -SPACE[2] },
  formsIn: { alignItems: "center", paddingEnd: SPACE[2] },
  form: { height: FORM, borderRadius: FORM / 2 },
  formIn: { justifyContent: "center", paddingHorizontal: SPACE[3] },
  address: { flex: 1, minWidth: 0, height: TOOLS_H, marginHorizontal: SPACE[2] },
});
