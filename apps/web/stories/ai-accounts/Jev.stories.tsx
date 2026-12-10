import type { JevKey } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/AI accounts/Jev",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: ["components/ai/Jev.tsx", "components/ai/JevProvider.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** `#jev` brings the card into view, as the desktop app's row does. */
const PATH = `/org/${ORG_ID}/settings/usage#jev`;
const body = () => within(document.body);

const KEY: JevKey = {
  source: "settings",
  via: "typesafe",
  hint: "Q7xP",
  state: "ok",
  month: { decisions: 1240, costUsd: 0.12 },
};

/** Walter owns this self-hosted server: Jev's card is his to set up. */
const jev = (over: Partial<JevKey>) => (s: FakeState) => {
  s.jev = { ...KEY, ...over };
  return s;
};

const card = () => body().findByRole("region", { name: "Jev" }, { timeout: 5000 });

/** No key yet: why Jev helps, and Set up Jev. */
export const NoKey: StoryObj = screen(PATH, {
  state: jev({ source: null, via: null, hint: null, state: "off", month: { decisions: 0, costUsd: 0 } }),
  play: async () => {
    await card();
  },
});

/** Set up Jev: where it is paid, each with its steps to a key. */
export const SetUp: StoryObj = screen(PATH, {
  state: jev({ source: null, via: null, hint: null, state: "off", month: { decisions: 0, costUsd: 0 } }),
  play: async () => {
    await userEvent.click(within(await card()).getByRole("button", { name: "Set up Jev" }));
    await body().findByRole("radiogroup", { name: "Where you pay for Jev" }, { timeout: 5000 });
  },
});

/** A working key: its last 4 and this month's use. */
export const KeySet: StoryObj = screen(PATH, {
  state: jev({}),
  play: async () => {
    await card();
  },
});

/** A key TypeSafe refused: what to do, and where. */
export const KeyRefused: StoryObj = screen(PATH, {
  state: jev({ state: "invalid" }),
  play: async () => {
    await card();
  },
});

/** Delete asks first. */
export const RemoveKey: StoryObj = screen(PATH, {
  state: jev({}),
  play: async () => {
    await userEvent.click(within(await card()).getByRole("button", { name: "Delete" }));
    await body().findByRole("dialog", { name: "Delete the Jev key?" }, { timeout: 5000 });
  },
});

/**
 * A decision model of its own (ADR 0295): a provider in use — a local server that wants no key — and another kept
 * for a swap, whose key is only ever its last 4.
 */
export const ProviderInUse: StoryObj = screen(PATH, {
  state: (s: FakeState) => {
    s.jev = { ...KEY, source: "provider", via: "systemone", hint: null };
    s.jevProviders = [
      {
        name: "Laya (local)",
        baseUrl: "http://127.0.0.1:8000",
        model: "multilingual",
        hasKey: false,
        keyHint: null,
        active: true,
      },
      {
        name: "LiteLLM",
        baseUrl: "https://decision.example.com",
        model: "typed-decisions",
        hasKey: true,
        keyHint: "9f2c",
        active: false,
      },
    ];
    return s;
  },
  play: async () => {
    await card();
    await body().findByRole("region", { name: "A decision model of your own" }, { timeout: 5000 });
  },
});

/** Adding one: its address, the model it answers with and, when it wants one, its key. */
export const AddProvider: StoryObj = screen(PATH, {
  state: (s: FakeState) => {
    s.jev = { ...KEY, source: "provider", via: "systemone", hint: null };
    s.jevProviders = [];
    return s;
  },
  play: async () => {
    const section = await body().findByRole("region", { name: "A decision model of your own" }, { timeout: 5000 });
    await userEvent.click(within(section).getByRole("button", { name: "Add a provider" }));
    await body().findByRole("dialog", { name: "Add a provider" }, { timeout: 5000 });
  },
});
