import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { PGLITE_EXTENSIONS } from "../src/pglite";

test("an upgrade moves pairings into connector_connections without changing ids, destinations or service ownership", async () => {
  const migrations = readMigrationFiles({ migrationsFolder });
  const before = migrations.findIndex((m) => m.sql.some((s) => s.includes('RENAME TO "coding_connections"')));
  const shared = migrations.findIndex((m) => m.sql.some((s) => s.includes('DROP TABLE "coding_connections"')));
  expect(before).toBeGreaterThan(0);
  expect(shared).toBeGreaterThan(before);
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
    const created = new Date("2026-01-01T00:00:00Z");
    await pg.query(
      "insert into maestri_links(id,org_id,machine_id,owner_user_id,created_at) values ($1,$2,$3,'owner',$4)",
      [id, org, machine, created],
    );
    await migrateInSteps(db, migrationsFolder, shared);
    const channel = crypto.randomUUID();
    const thread = crypto.randomUUID();
    await pg.query("insert into channels(id,org_id,name) values ($1,$2,'shop')", [channel, org]);
    await pg.query(
      `insert into coding_tasks(id,org_id,agent_id,channel_id,thread_id,run_id,request_key,provider,target_id,project_id,project,title)
       values (gen_random_uuid(),$1,$2,$3,$4,gen_random_uuid(),'request','maestri',$5,'shop','Shop','Cart')`,
      [org, agent, channel, thread, id],
    );
    const service = (owner: string | null) =>
      pg.query(
        `insert into connector_connections (org_id, connector, owner_user_id, label, auth_type, server_url)
         values ($1, 'github', $2, 'GitHub', 'oauth', 'https://example.com')`,
        [org, owner],
      );
    await service(null);
    await service("owner");
    await migrateInSteps(db, migrationsFolder, shared + 1);
    expect(
      (await pg.query("select to_regclass('maestri_links') as original, to_regclass('coding_connections') as previous"))
        .rows,
    ).toEqual([{ original: null, previous: null }]);
    expect(
      (
        await pg.query(
          `select c.id, c.connector, c.machine_id, c.owner_user_id, c.auth_type, c.server_url, c.secret_ciphertext, c.created_at, t.thread_id
           from connector_connections c join coding_tasks t on t.org_id=c.org_id and t.target_id=c.id
           where c.org_id=$1 and c.revoked_at is null`,
          [org],
        )
      ).rows,
    ).toEqual([
      {
        id,
        connector: "machine:maestri",
        thread_id: thread,
        created_at: created,
        machine_id: machine,
        owner_user_id: "owner",
        auth_type: "machine",
        server_url: "",
        secret_ciphertext: null,
      },
    ]);
    expect((await pg.query("select provider,target_id from coding_destinations where org_id=$1", [org])).rows).toEqual([
      { provider: "orca", target_id: machine },
    ]);
    await expect(service(null)).rejects.toMatchObject({ code: "23505" });
    await expect(service("owner")).rejects.toMatchObject({ code: "23505" });
    const pair = (app: string, machineId = machine, orgId = org) =>
      pg.query(
        `insert into connector_connections (org_id,connector,machine_id,owner_user_id,label,auth_type,server_url)
         values ($1,$2,$3,'owner','App','machine','')`,
        [orgId, `machine:${app}`, machineId],
      );
    const pairings = async () =>
      (await pg.query("select machine_id from connector_connections where org_id=$1 and machine_id is not null", [org]))
        .rows;
    await pair("another-app");
    await pair("maestri", second);
    await expect(pair("maestri")).rejects.toMatchObject({ code: "23505" });
    await expect(pair("maestri", machine, other)).rejects.toMatchObject({ code: "23503" });
    for (const change of [
      "owner_user_id=null",
      "server_url='https://example.com'",
      "secret_ciphertext='secret'",
      "auth_type='oauth'",
      "machine_id=null",
    ]) {
      await expect(pg.query(`update connector_connections set ${change} where id=$1`, [id])).rejects.toMatchObject({
        code: "23514",
      });
    }
    await pg.query("update connector_connections set revoked_at=now() where id=$1", [id]);
    await pair("maestri");
    await pg.query("delete from machines where org_id=$1 and id=$2", [org, machine]);
    expect(await pairings()).toEqual([{ machine_id: second }]);
    await pg.query("delete from users where id='owner'");
    expect(await pairings()).toEqual([]);
    expect((await pg.query("select connector from connector_connections where org_id=$1", [org])).rows).toEqual([
      { connector: "github" },
    ]);
  } finally {
    await pg.close();
  }
}, 180_000);
