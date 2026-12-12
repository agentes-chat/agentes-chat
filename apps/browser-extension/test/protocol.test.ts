import { expect, test } from "bun:test";
import type { BrowserCommand, BrowserOffer } from "@agenteschat/adapters/browser-device";
import {
  allowedSite,
  needsApproval,
  type Profile,
  parsePairing,
  permissionPattern,
  suggestedPairing,
  validOffer,
} from "../src/protocol";

const server = "https://app.example.com";
const code = `acbp_${"A".repeat(32)}`;

test("only the app's two-part pairing text can select the server", () => {
  for (const address of [
    server,
    "https://workspace.example.com:4040",
    "http://localhost:3010",
    "http://127.0.0.1:3444",
  ]) {
    expect(parsePairing(`  ${address}/\n${code}  `)).toEqual({ server: address, code });
  }
  for (const address of [
    "http://example.com",
    "http://localhost.example.com",
    "http://10.0.0.1",
    "http://[::1]",
    "file:///etc",
    "https://*",
    "https://*.example.com",
    "https://one.example.com@two.example.com",
    "https://example.com/#",
    "https://example.com?next=other",
    "https://example.com/subpath",
    "chrome://extensions",
  ])
    expect(parsePairing(`${address} ${code}`)).toBeNull();
  for (const input of [
    "",
    server,
    code,
    `${server} ${code} more`,
    `${server} ${code}-`,
    `${server} acbd_${"x".repeat(43)}`,
  ])
    expect(parsePairing(input)).toBeNull();
});

test("the in-page suggestion can only connect back to the Devices page's own origin", () => {
  const app = `${server}/org/example/settings/devices`;
  expect(suggestedPairing(app, `${server} ${code}`)).toEqual({ server, code });
  for (const url of [
    undefined,
    server,
    `${app}/other`,
    app.replace("app.", "other."),
    app.replace("example", "example/more"),
  ]) {
    expect(suggestedPairing(url, `${server} ${code}`)).toBeNull();
  }
  expect(suggestedPairing(app, `${server}:8080 ${code}`)).toBeNull();
  expect(suggestedPairing(app, `https://example.com ${code}`)).toBeNull();
  expect(suggestedPairing(app, "not a pairing code")).toBeNull();
});

test("native patterns never ask for a wildcard host and the document check includes the port", () => {
  expect(permissionPattern("https://files.example.com:8090/path?a=1")).toBe("https://files.example.com/*");
  expect(permissionPattern("http://127.0.0.1:5010")).toBe("http://127.0.0.1/*");
  for (const value of ["https://*/", "http://%2a.example.com", "chrome-extension://id/file", "javascript:void(0)"])
    expect(() => permissionPattern(value)).toThrow("access");
  expect(allowedSite("https://files.example.com:8090/home", server, ["*.example.com"])?.origin).toBe(
    "https://files.example.com:8090",
  );
  expect(allowedSite("https://files.example.com:8090/home", server, ["example.com"])).toBeNull();
  for (const value of [
    undefined,
    "",
    server,
    `${server}/org/one`,
    "https://chromewebstore.google.com/detail/id",
    "https://microsoftedge.microsoft.com/addons",
    "http://name:pass@example.com",
    "about:blank",
    "chrome://settings",
  ])
    expect(allowedSite(value, server)).toBeNull();
});

const profile: Profile = {
  id: "mine",
  name: "Browser",
  workspace: "Acme",
  orgId: "here",
  paused: false,
  agents: [{ id: "dev", name: "Dev" }],
};
const read: BrowserCommand = { action: "read", tab: "shared" };
const offer: BrowserOffer = {
  id: "one",
  agentId: "dev",
  agentName: "Dev",
  domains: null,
  expiresAt: Date.now() + 90000,
  command: read,
};

test("only a current offer to the chosen agent on an unpaused browser is actionable", () => {
  expect(validOffer(offer, profile)).toEqual(read);
  expect(validOffer(offer, { ...profile, paused: true })).toBeNull();
  expect(validOffer(offer, { ...profile, agents: [] })).toBeNull();
  for (const invalid of [
    { agentId: "other" },
    { expiresAt: Date.now() - 1 },
    { expiresAt: Infinity },
    { domains: "*" },
    { domains: [42] },
    { command: { action: "execute", tab: "shared" } },
    { command: { action: "navigate", url: "file:///etc", tab: "shared" } },
  ])
    expect(validOffer({ ...offer, ...invalid } as BrowserOffer, profile)).toBeNull();
});

test("only listing, reading and scrolling a shared tab run without another local decision", () => {
  const target = { tab: "current", ref: "row" };
  for (const command of [{ action: "tabs" }, read, { ...target, action: "scroll", pixels: 100 }] as const)
    expect(needsApproval(command)).toBe(false);
  const changes: BrowserCommand[] = [
    { action: "open", url: "https://example.com" },
    { action: "navigate", tab: target.tab, url: "https://example.com" },
    { action: "focus", tab: target.tab },
    { action: "screenshot", tab: target.tab },
    { action: "close", tab: target.tab },
    { action: "click", ...target },
    { action: "fill", ...target, text: "hello" },
    { action: "select", ...target, text: "one" },
    { action: "press", ...target, key: "Enter" },
  ];
  for (const command of changes) expect(needsApproval(command)).toBe(true);
});
