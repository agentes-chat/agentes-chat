import { describe, expect, test } from "bun:test";
import { createTestDatabase, openTestDatabases, trackOpenTestDatabase } from "./pglite";

describe("open test databases", () => {
  test.skipIf(!!process.env.TEST_DATABASE_URL)(
    "an open database is counted with where it was opened, and closing twice is fine",
    async () => {
      const before = openTestDatabases().count;
      const handle = await createTestDatabase();
      try {
        expect(openTestDatabases().count).toBe(before + 1);
        expect(openTestDatabases().where.some((w) => w.includes("open-databases.test.ts"))).toBe(true);
      } finally {
        await handle.close();
        await handle.close();
      }
      expect(openTestDatabases().count).toBe(before);
    },
  );

  test("past the cap the next database is refused, naming where the open ones were opened", async () => {
    const before = openTestDatabases().count;
    const first = await createTestDatabase();
    try {
      expect(() => trackOpenTestDatabase(before + 1)).toThrow(/TEST_MAX_OPEN_DBS[\s\S]*open-databases\.test\.ts/);
      expect(openTestDatabases().count).toBe(before + 1);
    } finally {
      await first.close();
    }
  });
});
