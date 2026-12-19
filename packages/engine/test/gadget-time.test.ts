import { expect, test } from "bun:test";
import { posixTz, zoneOffsetMinutes } from "../src";

const at = new Date("2026-12-12T12:00:00Z");

test("a zone without daylight saving is its offset, written the way the Charm's C library reads it", () => {
  expect(posixTz("America/Sao_Paulo", at)).toBe("<-03>3");
  expect(posixTz("UTC", at)).toBe("<+00>0");
  expect(posixTz("Asia/Kolkata", at)).toBe("<+0530>-5:30");
  expect(posixTz("Asia/Tokyo", at)).toBe("<+09>-9");
});

test("daylight saving comes as the year's two changes, by month, week and weekday, at the local time", () => {
  expect(posixTz("America/New_York", at)).toBe("<-05>5<-04>,M3.2.0/2,M11.1.0/2");
  expect(posixTz("Europe/Lisbon", at)).toBe("<+00>0<+01>,M3.5.0/1,M10.5.0/2");
  expect(posixTz("Europe/Berlin", at)).toBe("<+01>-1<+02>,M3.5.0/2,M10.5.0/3");
  // South of the equator the summer starts late in the year and ends early in the next.
  expect(posixTz("Australia/Sydney", at)).toBe("<+10>-10<+11>,M10.1.0/2,M4.1.0/3");
});

test("offsets in minutes, east positive", () => {
  expect(zoneOffsetMinutes("America/Sao_Paulo", at.getTime())).toBe(-180);
  expect(zoneOffsetMinutes("America/New_York", Date.parse("2026-07-01T12:00:00Z"))).toBe(-240);
});
