/**
 * The forms a pushed picker is opened from, as each opens its own, for a world that has them (`World.forms`): opened
 * as the app starts (host.tsx), before any screen, so each picker's link shows the list its form gives it. Titles are
 * read when a screen draws them, once the app's words are loaded. Picture builds only.
 */
import i18n from "i18next";
import { openAgentChoose } from "@/features/agents/agent-choose";
import { fullLook } from "@/features/agents/edit";
import { openLookPart } from "@/features/agents/look-part";
import { startConnectAi } from "@/features/ai/connect-flow";
import { setSignInFlow } from "@/features/auth/sign-in-flow";
import { openPeoplePick } from "@/features/calendar/people-pick";
import { openAgentPick } from "@/features/dashboards/agent-pick";
import { openEditRoles } from "@/features/dashboards/edit-roles";
import { openOptionPick } from "@/features/dashboards/option-pick";
import { openPersonChoose } from "@/features/team/person-choose";
import { ADA_ID, ADMIN_ROLE_ID, ATLAS_ID } from "../../web/test/fake-api";
import { BOARD_ID, EMPTY_BOARD_ID, SIGN_IN_FLOWS } from "./worlds";

const t = (key: string) => i18n.t(key);
const nothing = () => {};

export function openForms() {
  // Who Ada reports to, from her page.
  openAgentChoose({
    get title() {
      return t("team.reportsTo.label");
    },
    ids: [ATLAS_ID],
    picked: [],
    get none() {
      return t("team.reportsTo.none");
    },
    get note() {
      return t("team.reportsTo.help");
    },
    apply: nothing,
  });
  // Ada's eyes, from Edit agent.
  openLookPart({ part: "eyes", look: fullLook(undefined), apply: nothing });
  // A routine's agent, from New routine.
  openAgentPick({
    agentId: ADA_ID,
    get title() {
      return t("routines.form.agent");
    },
    note: "",
    everyone: true,
    ids: [ADA_ID, ATLAS_ID],
    apply: nothing,
  });
  // Where a pinned chart goes, from Pin to a board.
  openOptionPick({
    get title() {
      return t("dashboards.newWidget.destination");
    },
    value: "home",
    options: [
      {
        key: "home",
        icon: "home",
        get label() {
          return t("dashboards.home");
        },
      },
      { key: BOARD_ID, icon: "chart", label: "Acme today" },
      { key: EMPTY_BOARD_ID, icon: "chart", label: "Quarter plan" },
    ],
    apply: nothing,
  });
  // Who else may talk to Ada, from a role's agents.
  openPersonChoose({
    get title() {
      return t("mobile.roles.agents.addPerson");
    },
    people: [{ userId: "u-joao", name: "João", sub: "joao@example.com" }],
    picked: null,
    apply: nothing,
  });
  // Who takes part in an event, from New event.
  openPeoplePick({ value: [{ type: "person", id: "u-joao" }], apply: nothing });
  // Which roles may edit a board shared with the workspace, from Share board.
  openEditRoles({ audience: "workspace", roleIds: [], editRoleIds: [ADMIN_ROLE_ID], apply: nothing });
  // Connect an AI, past its first page: `connect-1`, the first flow of the app.
  startConnectAi({});
  // The sign-in past its email: Walter's account, an address new here, and one that can't sign up.
  const email = "walter@example.com";
  setSignInFlow(SIGN_IN_FLOWS.account, {
    start: "in",
    email,
    options: { account: true, password: true, providers: ["google", "github"], canSignUp: false },
  });
  setSignInFlow(SIGN_IN_FLOWS.social, {
    start: "in",
    email,
    options: { account: true, password: false, providers: ["google"], canSignUp: false },
  });
  setSignInFlow(SIGN_IN_FLOWS.new, {
    start: "up",
    email: "bento@example.com",
    options: { account: false, password: false, providers: [], canSignUp: true },
  });
  setSignInFlow(SIGN_IN_FLOWS.closed, {
    start: "in",
    email: "bento@example.com",
    options: { account: false, password: false, providers: [], canSignUp: false },
  });
}
