import { expect, test } from "bun:test";
import { databaseProviderOf, readAllGrantSql } from "../src/lib/databases";
import { likeliestFirst } from "../src/lib/which-agent";

test("the agent something was connected for, then who has another, mine, the rest, the right hand last", () => {
  const agent = (id: string, extra: object = {}) => ({ id, builtin: null, ownerUserId: null, ...extra });
  const agents = [
    agent("lodi", { builtin: "right_hand", ownerUserId: "me" }),
    agent("team"),
    agent("mine", { ownerUserId: "me" }),
    agent("has"),
    agent("asked"),
  ];
  const order = (o: object) =>
    likeliestFirst(agents as Parameters<typeof likeliestFirst>[0][number][], {
      has: new Set(["has"]),
      me: "me",
      ...o,
    }).map((a) => a.id);
  expect(order({ forAgent: "asked" })).toEqual(["asked", "has", "mine", "team", "lodi"]);
  expect(order({ has: new Set() })).toEqual(["mine", "team", "has", "asked", "lodi"]);
});

test("where a database is, from its address or its server's name", () => {
  expect(databaseProviderOf("postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres")).toBe(
    "supabase",
  );
  expect(databaseProviderOf("postgresql://u:p@ep-cool-1.us-east-2.aws.neon.tech/neondb?sslmode=require")).toBe("neon");
  expect(databaseProviderOf("postgres://u:p@w@rd/x@shop.abc.us-east-1.rds.amazonaws.com/app")).toBe("rds");
  expect(databaseProviderOf("autorack.proxy.rlwy.net")).toBe("railway");
  expect(databaseProviderOf("dpg-1.oregon-postgres.render.com")).toBe("render");
  expect(databaseProviderOf("postgres://u:p@db.example.com/app")).toBe("other");
  expect(databaseProviderOf("postgres://u:p@supabase.co.example.com/app")).toBe("other");
  for (const none of ["", "postgres://", "my database"]) expect(databaseProviderOf(none)).toBeNull();
});

test("the grant names the user as Postgres reads it", () => {
  expect(readAllGrantSql("reader")).toBe("grant pg_read_all_data to reader;");
  expect(readAllGrantSql("postgres.abc")).toBe('grant pg_read_all_data to "postgres.abc";');
});
