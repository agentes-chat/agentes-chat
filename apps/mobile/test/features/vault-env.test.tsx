import { expect, test } from "bun:test";
import type { ApiClient, VaultKeysImportInput } from "@agenteschat/client";
import { useState } from "react";
import { field, phone, press, pressable, show, swipeBack, type, words } from "../render";

const { VaultEnvScreen } = await import("../../src/features/vault/VaultEnvScreen");
const { default: ReviewRoute } = await import("../../app/(app)/(main,sheet)/settings/vault-env-review");

/** The paste with the review pushed over it, as the stack holds both: "Stack" opens and closes the review. */
const Flow = () => {
  const [reviewing, setReviewing] = useState(false);
  return (
    <>
      <VaultEnvScreen scope="team" />
      {reviewing ? <ReviewRoute /> : null}
      <button type="button" onClick={() => setReviewing(!reviewing)}>
        Stack
      </button>
    </>
  );
};

async function pasted() {
  const sent: VaultKeysImportInput[] = [];
  await show(<Flow />, {
    server: (api) => {
      api.vault = {
        overview: async () => ({ items: [], connections: [], sources: [], canManageTeam: true }),
        importKeys: async (_org: string, input: VaultKeysImportInput) => {
          sent.push(input);
          return { added: 1, replaced: 0, skipped: 0 };
        },
      } as unknown as NonNullable<ApiClient["vault"]>;
    },
  });
  await type(/paste/, "API_KEY=made-up-value");
  await press("Review");
  await press("Stack");
  return sent;
}

test("pasted keys reach their review, are saved where they were asked for, and the flow closes without asking", async () => {
  const sent = await pasted();
  expect(phone.opened).toEqual(["/settings/vault-env-review"]);
  expect(field(/paste/).value).toBe("API_KEY=made-up-value");
  await press(/^API_KEY/);
  expect(words()).toContain("made-up-value");
  await press(/^Import|^Save/);
  expect(sent).toMatchObject([{ scope: "team", keys: [{ keyName: "API_KEY", secret: "made-up-value" }] }]);
  expect(phone.opened.at(-1)).toBe("/settings/vault");
  await swipeBack();
  expect(phone.back).toBe(1);
});

test("pasted keys are kept nowhere once their review closes: opened again, it starts over", async () => {
  await pasted();
  expect(pressable(/^API_KEY/)).not.toBeNull();
  await press("Stack");
  await press("Stack");
  expect(pressable(/^API_KEY/)).toBeNull();
  // The paste still asks, on its way out: nothing was saved. `replace` waits for the answer.
  await press("Discard");
  expect(phone.opened.at(-1)).toBe("/settings/vault-env?scope=personal");
});
