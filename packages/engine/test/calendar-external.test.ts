import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFakeComposioClient, fakeMailAuthError, MailError } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  agentEvents,
  calendarRange,
  composioToolkitUrl,
  composioUserId,
  enableCaches,
  externalCalendar,
  meterComposio,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let fake: ReturnType<typeof createFakeComposioClient>;
let made = 0;
beforeEach(async () => {
  f = await setup();
  fake = createFakeComposioClient({ beforeToolCall: meterComposio({ db: f.db, cap: 0 }) });
  fake.answer("GOOGLECALENDAR_EVENTS_LIST", { items: [item({})] });
});
afterEach(async () => {
  enableCaches(false);
  await f.close();
});

const FROM = "2026-10-01T03:00:00.000Z";
const TO = "2026-12-01T03:00:00.000Z";
const URL = "https://calendar.example.com/event?eid=g1";
const item = (over: Record<string, unknown>) => ({
  id: "g1",
  status: "confirmed",
  summary: "Dentist",
  start: { dateTime: "2026-10-14T08:30:00-03:00" },
  end: { dateTime: "2026-10-14T09:30:00-03:00" },
  htmlLink: URL,
  ...over,
});
const read = (userId = f.owner.id, from = FROM, to = TO) =>
  externalCalendar({ db: f.db, composio: { client: fake.client } }, userId, f.org.id, from, to);

/** Google Calendar connected by `by`: theirs alone, or the team's. */
async function connected(by: string, { personal = true, status = "active" } = {}) {
  const owner = personal ? by : null;
  const link = await fake.client.createConnectLink({
    toolkit: "googlecalendar",
    userId: composioUserId(f.org.id, owner),
    callbackUrl: "https://chat.example.com/back",
  });
  fake.activate(link.connectedAccountId, "");
  const [row] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector: `custom:calendar-${++made}`,
      label: `Google Calendar ${made}`,
      toolPrefix: `google_calendar_${made}`,
      authType: "oauth",
      serverUrl: composioToolkitUrl("googlecalendar"),
      composioAccountId: link.connectedAccountId,
      createdByUserId: by,
      ownerUserId: owner,
      status,
    })
    .returning();
  if (!row) throw new Error("no connection");
  return row;
}

describe("the viewer's own Google Calendar", () => {
  test("only who connected it sees it, and nothing of it is in the workspace's calendar", async () => {
    const bia = await addMember(f.db, f.org.id, "admin", "bia-reads");
    expect(await read()).toEqual({ events: [], reconnectId: null });
    expect(fake.state.executions).toEqual([]);
    const { composioAccountId } = await connected(f.owner.id);
    expect(await read()).toEqual({
      events: [
        {
          id: "g1",
          title: "Dentist",
          start: "2026-10-14T11:30:00.000Z",
          end: "2026-10-14T12:30:00.000Z",
          allDay: false,
          startDate: null,
          endDate: null,
          location: null,
          url: URL,
        },
      ],
      reconnectId: null,
    });
    expect(fake.state.executions).toEqual([
      expect.objectContaining({
        slug: "GOOGLECALENDAR_EVENTS_LIST",
        account: {
          connectedAccountId: composioAccountId ?? "",
          userId: composioUserId(f.org.id, f.owner.id),
          toolkit: "googlecalendar",
        },
        args: expect.objectContaining({ calendarId: "primary", timeMin: FROM, timeMax: TO, singleEvents: true }),
      }),
    ]);
    expect((await read(bia.id)).events).toEqual([]);
    expect((await calendarRange({ db: f.db }, f.owner.id, f.org.id, FROM, TO)).events).toEqual([]);
    expect(
      await agentEvents({ db: f.db }, f.org.id, f.agent.id, [f.general.id], f.owner.id, new Date(FROM), new Date(TO)),
    ).toEqual([]);
  });

  test("a team connection shows to the one who connected it alone; their personal one comes first", async () => {
    const bia = await addMember(f.db, f.org.id, "admin", "bia-team");
    const team = await connected(f.owner.id, { personal: false });
    expect((await read()).events).toHaveLength(1);
    expect((await read(bia.id)).events).toEqual([]);
    const mine = await connected(f.owner.id);
    await read();
    expect(fake.state.executions.map((e) => e.account.connectedAccountId)).toEqual([
      team.composioAccountId ?? "",
      mine.composioAccountId ?? "",
    ]);
    // Disconnected, the other one is read.
    await f.db
      .update(schema.connectorConnections)
      .set({ revokedAt: new Date() })
      .where(eq(schema.connectorConnections.id, mine.id));
    await read();
    expect(fake.state.executions.at(-1)?.account.connectedAccountId).toBe(team.composioAccountId ?? "");
  });

  test("days are inclusive, a Meet is its place, and what they don't go to is left out", async () => {
    await connected(f.owner.id);
    const meet = "https://meet.google.com/abc-defg-hij";
    const teams = "https://teams.microsoft.com/meet/123456";
    fake.answer("GOOGLECALENDAR_EVENTS_LIST", {
      response_data: {
        items: [
          item({ id: "days", start: { date: "2026-10-14" }, end: { date: "2026-10-16" }, summary: undefined }),
          item({ id: "meet", hangoutLink: meet, location: "Room 2" }),
          item({ id: "teams", hangoutLink: meet, location: teams }),
          item({ id: "link", htmlLink: "javascript:alert(1)" }),
          item({ id: "cancelled", status: "cancelled" }),
          item({ id: "declined", attendees: [{ self: true, responseStatus: "declined" }] }),
          item({ id: "others", attendees: [{ responseStatus: "declined" }] }),
          item({ id: "office", eventType: "workingLocation" }),
          item({ id: "broken", start: {} }),
          null,
        ],
      },
    });
    const { events } = await read();
    expect(events.map((e) => e.id)).toEqual(["days", "meet", "teams", "link", "others"]);
    expect(events[0]).toMatchObject({ title: "", allDay: true, startDate: "2026-10-14", endDate: "2026-10-15" });
    expect(events.map((e) => e.location)).toEqual([null, meet, teams, null, null]);
    expect(events[3]?.url).toBeNull();
  });

  test("a sign-in that stopped working is said, and not asked again; any other failure shows nothing", async () => {
    const row = await connected(f.owner.id);
    fake.state.failWith = new MailError("busy", true);
    expect(await read()).toEqual({ events: [], reconnectId: null });
    fake.state.failWith = fakeMailAuthError();
    expect(await read()).toEqual({ events: [], reconnectId: row.id });
    fake.state.failWith = null;
    expect(await read()).toEqual({ events: [], reconnectId: row.id });
    expect(fake.state.executions).toEqual([]);
  });

  test("a range is read once in five minutes, a failed read never kept, and two months are the most", async () => {
    await connected(f.owner.id);
    enableCaches();
    fake.state.failWith = new MailError("busy", true);
    await read();
    fake.state.failWith = null;
    for (let i = 0; i < 3; i++) expect((await read()).events).toHaveLength(1);
    expect(fake.state.executions).toHaveLength(1);
    await expect(read(f.owner.id, FROM, "2027-01-01T03:00:00.000Z")).rejects.toThrow(ValidationError);
  });

  test("a server without Composio has none", async () => {
    await connected(f.owner.id);
    expect(await externalCalendar({ db: f.db, composio: null }, f.owner.id, f.org.id, FROM, TO)).toEqual({
      events: [],
      reconnectId: null,
    });
  });
});
