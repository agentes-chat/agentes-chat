import { expect, test } from "bun:test";
import { keys } from "@agenteschat/client";
import { fakeDevicesOf } from "../../../web/test/fake-api";
import { acmeDevices, acmeState, MAC } from "../../../web/test/fixtures/devices";
import { ORG_ID, phone, press, pressable, Stacked, show, tell, until, words } from "../render";

const { IphoneSetupScreen } = await import("../../src/features/devices/IphoneSetupScreen");
const { default: ConnectRoute } = await import("../../app/(app)/(main)/settings/devices/connect");

const GUIDE = "/settings/devices/iphone-setup";
const only = (os?: string) => {
  const list = acmeDevices();
  const devices = os ? list.devices.filter((d) => d.id === MAC).map((d) => ({ ...d, os, phones: [] })) : [];
  return { ...list, devices };
};

/** The iPhone's guide with no computer connected; what it gives connects this person's one, of that system. */
async function guide() {
  const { api, client } = await show(
    <Stacked
      first={null}
      screens={{ [GUIDE]: IphoneSetupScreen, "/settings/devices/connect": ConnectRoute }}
      starts={[GUIDE]}
    />,
    { state: acmeState(), server: (api) => fakeDevicesOf.get(api)?.set(only()) },
  );
  return (os: string) =>
    tell(() => {
      fakeDevicesOf.get(api)?.set(only(os));
      void client.invalidateQueries({ queryKey: keys.devices(ORG_ID) });
    });
}

test("an iPhone with no Mac goes to the Mac's steps, never back to the list that sent it here", async () => {
  const connects = await guide();
  await press("Connect a Mac");
  expect(words()).toContain("Get the agentes.chat app on it");
  expect(pressable("Connect this iPhone")).toBeNull();

  await press("Share the link");
  const { message } = phone.opened.at(-1) as { message: string };
  expect(message).toEndWith("/download");
  expect(words()).toContain(message.replace(/^https?:\/\//, ""));

  // The Mac is in: the guide goes on by itself, on that Mac.
  await connects("darwin");
  await until(() => expect(words()).toContain("Plug into Sam's MacBook Pro"));
  expect(words()).not.toContain("Get the agentes.chat app on it");
});

test("the terminal line, for a Mac that can't install the app, comes back to the guide too", async () => {
  const connects = await guide();
  await press("Connect a Mac");
  await press("Can't install the app on it? Use a terminal line");
  expect(words()).toContain("Works once, for 10 minutes");
  await connects("darwin");
  await until(() => expect(words()).toContain("Plug into Sam's MacBook Pro"));
});

test("a computer that can't take an iPhone is said to be in, and a Mac is still asked for", async () => {
  const connects = await guide();
  await press("Connect a Mac");
  await connects("win32");
  await until(() => expect(words()).toContain("Connected: Sam's MacBook Pro"));
  expect(words()).toContain("An iPhone connects through a Mac of yours");
  expect(pressable("Done")).toBeNull();
});
