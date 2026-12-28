import { ADA_ID, ATLAS_ID, type FakeState } from "../../web/test/fake-api";
import { DESIGN_ID } from "./worlds";

/** Ada in a section of one's own beside #design, and Atlas off the person's list ("Agentes escondidos" in Personalizar). */
export function ownList(state: FakeState) {
  state.sidebarView = {
    agentSort: "workspace",
    pins: null,
    sections: [{ id: "s-launch", name: "Launch", channelIds: [DESIGN_ID, `agent:${ADA_ID}`] }],
    hiddenAgents: [ATLAS_ID],
  };
}
