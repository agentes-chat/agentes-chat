import { expect, setDefaultTimeout, test } from "bun:test";
import { createTestServer } from "./harness";

setDefaultTimeout(60_000);

test("the document pages are drawn in is for anyone, sealed by its answer, and kept with it", async () => {
  // Apps are off here: live blocks and agents' pages need it all the same.
  const t = await createTestServer();
  try {
    const { status, headers } = await t.app.request("/api/page-frame");
    expect(status).toBe(200);
    expect(headers.get("content-type")).toStartWith("text/html");
    // No connection of its own, no origin, and in no one else's site.
    expect(headers.get("connection-allowlist")).toBe("()");
    expect(headers.get("permissions-policy")).toBe("focus-without-user-activation=()");
    expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
    const policy = headers.get("content-security-policy")?.split("; ") ?? [];
    for (const rule of ["default-src 'none'", "sandbox allow-scripts allow-forms", "frame-ancestors 'self'"])
      expect(policy).toContain(rule);
    expect(headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    expect(headers.get("set-cookie")).toBeNull();
  } finally {
    await t.close();
  }
});
