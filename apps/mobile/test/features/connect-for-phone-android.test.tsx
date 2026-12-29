import { expect, test } from "bun:test";
import { fakeDevicesOf } from "../../../web/test/fake-api";
import { acmeDevices, acmeState, MAC } from "../../../web/test/fixtures/devices";
import { pressable, show, words } from "../render";

await import("../native");
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { AndroidSetupScreen } = await import("../../src/features/devices/AndroidSetupScreen");

/** The phone's guide with that many computers of this person's. */
const guide = (count: number) => {
  const list = acmeDevices();
  const mine = list.devices.filter((d) => d.id === MAC).map((d) => ({ ...d, os: "win32", phones: [] }));
  const devices = ["Front desk", "Back office"]
    .slice(0, count)
    .flatMap((name) => mine.map((d) => ({ ...d, id: name, name })));
  return show(<AndroidSetupScreen />, {
    state: acmeState(),
    server: (api) => fakeDevicesOf.get(api)?.set({ ...list, devices }),
  });
};

test("an Android phone's guide asks to connect a computer only while there is none", async () => {
  await guide(0);
  expect(pressable("Connect a computer")).not.toBeNull();
  await guide(2);
  expect(words()).toContain("Front desk");
  expect(pressable("Connect a computer")).toBeNull();
});
