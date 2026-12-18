import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { canEscapeTool, isFlowPath, notePlace, returnPlace, toolBackFallback } from "@/lib/return-to";

afterEach(() => sessionStorage.clear());

test("a flow's exits go back to the last page shown outside a flow, in that workspace only", () => {
  expect(returnPlace("o1")).toBe("/org/o1");
  notePlace("/org/o1/c/eng?m=m-9");
  // The flows themselves, and pages outside a workspace, are never a place to go back to.
  notePlace("/org/o1/agents/new?channel=eng");
  notePlace("/onboarding");
  notePlace("/login?redirect=%2F");
  expect(returnPlace("o1")).toBe("/org/o1/c/eng?m=m-9");
  // Another workspace's flow falls back to its own address.
  expect(returnPlace("o2")).toBe("/org/o2");
  expect(returnPlace("o2", "/org/o2/home")).toBe("/org/o2/home");
  // A workspace whose id starts like this one's is another workspace.
  expect(returnPlace("o")).toBe("/org/o");
  notePlace("/org/o1/settings/members");
  expect(returnPlace("o1")).toBe("/org/o1/settings/members");
});

test("which screens are flows", () => {
  expect(isFlowPath("/org/o1/agents/new")).toBe(true);
  expect(isFlowPath("/org/o1/agents/new/")).toBe(true);
  expect(isFlowPath("/onboarding")).toBe(true);
  expect(isFlowPath("/org/o1/agents/a-1")).toBe(false);
  expect(isFlowPath("/org/o1/c/eng")).toBe(false);
});

test("desktop tools with no back entry return to this workspace's last conversation or Home", () => {
  notePlace("/org/o1/c/eng?m=42");
  notePlace("/org/o2/dm/agent");
  notePlace("/org/o1/calendar");
  notePlace("/org/o1/dashboards/sales");
  expect(toolBackFallback("o1", "/org/o1/calendar", false)).toBe("/org/o1/c/eng");
  expect(toolBackFallback("o2", "/org/o2/dashboards/", false)).toBe("/org/o2/dm/agent");
  expect(toolBackFallback("o3", "/org/o3/dashboards/sales", false)).toBe("/org/o3/home");
  expect(toolBackFallback("o1", "/org/o1/calendar", true)).toBeNull();
  expect(toolBackFallback("o1", "/org/o1/wiki", false)).toBeNull();
});

test("Escape only leaves a tool on the page background with no open overlay", () => {
  expect(canEscapeTool(document.body)).toBe(true);
  expect(canEscapeTool(document.createElement("input"))).toBe(false);
  const overlay = document.createElement("div");
  document.body.append(overlay);
  try {
    for (const role of ["dialog", "alertdialog", "menu"]) {
      overlay.setAttribute("role", role);
      expect(canEscapeTool(document.body)).toBe(false);
    }
  } finally {
    overlay.remove();
  }
});
