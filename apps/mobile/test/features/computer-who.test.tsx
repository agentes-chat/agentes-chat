import { expect, test } from "bun:test";
import type { ApiClient, ComputerDevice } from "@agenteschat/client";
import { fakeDevicesOf } from "../../../web/test/fake-api";
import { acmeDevices, MAC } from "../../../web/test/fixtures/devices";
import { show, words } from "../render";

const { ComputerSection } = await import("../../src/features/devices/ComputerSection");
const { DeviceAudienceScreen } = await import("../../src/features/devices/AudienceScreen");
const { DevicesScreen } = await import("../../src/features/devices/DevicesScreen");

const line = "Agents that work on this computer use it for whoever can talk to them.";
const others = "Who can use it through other agents";
/** The fixture's list, with agents working on Sam's Mac or none. */
const listWith = (agentsHere: boolean) => {
  const list = acmeDevices();
  for (const d of list.devices) d.agentsHere = agentsHere && d.id === MAC;
  return list;
};
const server = (agentsHere: boolean) => (api: ApiClient) => fakeDevicesOf.get(api)?.set(listWith(agentsHere));
const mac = (agentsHere: boolean) => listWith(agentsHere).devices.find((d) => d.id === MAC) as ComputerDevice;

test("who can use a computer agents work on is about other agents, on its page and where it is picked", async () => {
  // With none, the plain question, true as it reads.
  for (const agentsHere of [true, false]) {
    for (const screen of [
      <ComputerSection key="page" device={mac(agentsHere)} name={mac(agentsHere).name} />,
      <DeviceAudienceScreen key="pick" deviceId={MAC} />,
    ]) {
      await show(screen, { server: server(agentsHere) });
      expect({ on: screen.key, title: words().includes(others), line: words().includes(line) }).toEqual({
        on: screen.key,
        title: agentsHere,
        line: agentsHere,
      });
    }
  }
});

test("the list counts in the agents that work on a computer, once and never on its phones", async () => {
  await show(<DevicesScreen />, { server: server(true) });
  expect(words().split("plus its agents").length - 1).toBe(1);
  await show(<DevicesScreen />, { server: server(false) });
  expect(words()).toContain(mac(false).name);
  expect(words()).not.toContain("plus its agents");
});
