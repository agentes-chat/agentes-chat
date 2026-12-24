import { expect, test } from "bun:test";
import { type SkillDetail, useSkills } from "@agenteschat/client";
import { ADA_ID, ORG_ID, phone, show } from "../render";

const { SkillScreen } = await import("../../src/features/settings/SkillsScreen");

test("a team skill just installed asks which agents know it, while none does", async () => {
  const opened = async (over: Partial<SkillDetail>, teach = true) => {
    const Installed = () => {
      const id = useSkills(ORG_ID).data?.[0]?.id;
      return id ? <SkillScreen id={id} teach={teach} /> : null;
    };
    await show(<Installed />, {
      server: (api) => {
        const { get } = api.skills;
        api.skills.get = async (org, id) => ({ ...(await get(org, id)), ownerUserId: null, agentIds: [], ...over });
      },
    });
    return phone.opened;
  };
  expect(await opened({})).toEqual(["/agent-choose"]);
  expect(await opened({ agentIds: [ADA_ID] })).toEqual([]);
  expect(await opened({ ownerUserId: "u-walter" })).toEqual([]);
  expect(await opened({}, false)).toEqual([]);
});
