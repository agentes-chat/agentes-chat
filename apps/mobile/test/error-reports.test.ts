import { afterEach, describe, expect, it, mock } from "bun:test";
import type { ErrorTags } from "@agenteschat/adapters/error-reports";
import { NetworkError } from "@agenteschat/client";

mock.module("react-native", () => ({ Platform: { OS: "android" } }));
mock.module("expo-constants", () => ({ default: { expoConfig: { version: "1.2.3" } } }));

const captured: { error: unknown; tags: ErrorTags; unhandled: boolean }[] = [];
mock.module("@agenteschat/adapters/error-reports", () => ({
  newReportId: () => "0123456789abcdef0123456789abcdef",
  shortErrorId: (id: string) => id.slice(0, 8),
  noErrorReports: { capture: () => undefined, flush: async () => true },
  createErrorReporter: async () => ({
    capture: (error: unknown, tags: ErrorTags, unhandled: boolean) => void captured.push({ error, tags, unhandled }),
    flush: async () => true,
  }),
}));

const { catchGlobalErrors, reportError, reportsOn, startErrorReports } = await import("../src/lib/error-reports");

type Tracker = { allRejections: boolean; onUnhandled: (id: number, error: unknown) => void };
const g = globalThis as { HermesInternal?: unknown };

afterEach(() => {
  delete g.HermesInternal;
  captured.length = 0;
});

describe("phone error reports: off unless the server names where they go", () => {
  it("a server with no reports configured gets none, and what waited is dropped", async () => {
    reportError(new Error("before the server answered"));
    await startErrorReports(null);
    reportError(new Error("after"));
    expect(reportsOn()).toBe(false);
    expect(captured).toHaveLength(0);
  });
});

describe("phone error reports: promises nobody awaited", () => {
  it("in a release build, Hermes's unhandled rejections are reported, the network's are not", async () => {
    let tracker: Tracker | undefined;
    g.HermesInternal = {
      enablePromiseRejectionTracker: (options: Tracker) => {
        tracker = options;
      },
    };
    catchGlobalErrors(true);
    expect(tracker?.allRejections).toBe(true);
    await startErrorReports({ dsn: "https://public@errors.example.com/1", environment: "test", release: "" });
    const bug = new Error("boom");
    tracker?.onUnhandled(1, bug);
    tracker?.onUnhandled(2, new NetworkError(new Error("offline")));
    expect(captured).toHaveLength(1);
    expect(captured[0]?.error).toBe(bug);
    expect(captured[0]?.unhandled).toBe(true);
    expect(captured[0]?.tags).toMatchObject({ rejection: true, os: "android" });
  });

  it("a dev build keeps React Native's own tracker", () => {
    let called = false;
    g.HermesInternal = {
      enablePromiseRejectionTracker: () => {
        called = true;
      },
    };
    catchGlobalErrors(false);
    expect(called).toBe(false);
  });
});
