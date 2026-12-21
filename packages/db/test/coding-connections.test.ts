import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { PGLITE_EXTENSIONS } from "../src/pglite";

test("an upgrade preserves direct coding destinations and scopes new pairings to each app and computer", async () => {
  const before = readMigrationFiles({ migrationsFolder }).findIndex((m) =>
    m.sql.some((s) => s.includes('RENAME TO "coding_connections"')),
  );
  expect(before).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: PGLITE_EXTENSIONS });
  try {
    const db = drizzle(pg);
    await migrateInSteps(db, migrationsFolder, before);
    const org = crypto.randomUUID();
    const other = crypto.randomUUID();
    const agent = crypto.randomUUID();
    const machine = crypto.randomUUID();
    const second = crypto.randomUUID();
    await pg.query("insert into organizations(id,name) values ($1,'Shop'),($2,'Studio')", [org, other]);
    await pg.query("insert into users(id,name,email) values ('owner','Alba','alba@example.com')");
    await pg.query("insert into agents(id,org_id,name,handle,model) values ($1,$2,'Dev','dev','model')", [agent, org]);
    await pg.query(
      "insert into machines(id,org_id,name,paired_by_user_id) values ($1,$2,'Laptop','owner'),($3,$2,'Desk','owner')",
      [machine, org, second],
    );
    await pg.query("insert into coding_destinations(org_id,agent_id,provider,target_id) values ($1,$2,'orca',$3)", [
      org,
      agent,
      machine,
    ]);
    const id = crypto.randomUUID();
    await pg.query("insert into maestri_links(id,org_id,machine_id,owner_user_id) values ($1,$2,$3,'owner')", [
      id,
      org,
      machine,
    ]);
    await migrateInSteps(db, migrationsFolder, before + 1);
    expect(
      (await pg.query("select id,provider,machine_id,owner_user_id from coding_connections where org_id=$1", [org]))
        .rows,
    ).toEqual([{ id, provider: "maestri", machine_id: machine, owner_user_id: "owner" }]);
    expect((await pg.query("select to_regclass('public.maestri_links') as previous")).rows).toEqual([
      { previous: null },
    ]);
    expect((await pg.query("select provider,target_id from coding_destinations where org_id=$1", [org])).rows).toEqual([
      { provider: "orca", target_id: machine },
    ]);
    const pair = (provider: string, machineId = machine, orgId = org) =>
      pg.query(
        "insert into coding_connections(id,org_id,provider,machine_id,owner_user_id) values ($1,$2,$3,$4,'owner')",
        [crypto.randomUUID(), orgId, provider, machineId],
      );
    const pairings = async () =>
      (await pg.query("select machine_id from coding_connections where org_id=$1", [org])).rows;
    await pair("another-app");
    await pair("maestri", second);
    await expect(pair("maestri")).rejects.toMatchObject({ code: "23505" });
    await expect(pair("maestri", machine, other)).rejects.toMatchObject({ code: "23503" });
    await pg.query("delete from machines where org_id=$1 and id=$2", [org, machine]);
    expect(await pairings()).toEqual([{ machine_id: second }]);
    await pg.query("delete from users where id='owner'");
    expect(await pairings()).toEqual([]);
  } finally {
    await pg.close();
  }
}, 180_000);
