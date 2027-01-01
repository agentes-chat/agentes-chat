# People: who works here

Read this before an app needs somebody who may not use it: to choose whose turn it is, to find everyone of a role, to say what
time it is for them. `need.directory` asks for the list of the workspace's people, and whoever manages the workspace's apps
approves it once.

```ts
import { AppError, defineApp, mutation, need, query, z } from "@agenteschat/app";
import type { Ctx, PersonListed } from "@agenteschat/app";

async function everyone(ctx: Ctx): Promise<PersonListed[]> {
  const all: PersonListed[] = [];
  for (let after: string | null = null; ; ) {
    const { people, next } = await ctx.needs.team.list({ after });
    all.push(...people);
    if (next === null) return all;
    after = next;
  }
}

export default defineApp({
  name: "On duty",
  description: "Says who is on duty each day, and what time it is for them.",
  language: "en",
  needs: { team: need.directory({ label: "Choose who is on duty" }) },
  tools: {
    candidates: query(
      { description: "Who may be put on duty: everyone who holds a role", input: z.object({ role: z.string() }) },
      async (ctx, { role }) => {
        const its = (await everyone(ctx)).filter(({ roles }) => roles.includes(role));
        return its.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
      },
    ),
    put: mutation(
      { description: "Puts somebody on duty for a day", input: z.object({ day: z.iso.date(), person: z.string() }) },
      async (ctx, { day, person }) => {
        if (!(await ctx.needs.team.get(person))) throw new AppError("gone", "That person doesn't work here any more.");
        await ctx.sql.exec(
          "insert into duty (day, person) values ($1, $2) on conflict (day) do update set person = excluded.person",
          ...[day, person],
        );
      },
    ),
    onDuty: query({ description: "Who is on duty on a day", input: z.object({ day: z.iso.date() }) }, async (ctx, { day }) => {
      const { rows } = await ctx.sql.exec<{ person: string }>("select person from duty where day = $1", day);
      const one = rows[0] && (await ctx.needs.team.get(rows[0].person));
      return one ? { name: one.name, handle: one.handle, timeZone: one.timeZone } : null;
    }),
  },
});
```

```sql
-- migrations/0001_duty.sql
create table duty (day date primary key, person text not null);
```

## Whether to ask

- **The people who use the app need no approval**: `ctx.workspace.people()` lists them, and `ctx.caller.person` is who is
  there now. Ask for the directory only for the others.
- To have a person picked on a page, a `PersonPicker` is enough. It offers whoever uses the app, and gives your code the id.
- `label` says what the app does with the list: "Choose who is on duty", not "People".

## What it gives

- `list()` answers with 100 at most, in an order that stays and says nothing. Pass its `next` as `after` until it is `null`,
  then sort by what your page shows.
- `get(id)` is one person, or `null` for whoever isn't in the workspace now.
- Each has `name`, `handle` (without the `@`, or `null`), `roles` by name with the highest first, `owner`, `timeZone`, and
  `outsideOf`: whom somebody from outside the workspace works for, or `null`.
- **Nobody's photo, status or presence**, and no email address: those are asked for apart, below. Agents aren't in it.

## Their email addresses

Ask for them only where the app writes to people outside the chat. To tell somebody something, notify them (`notifications.md`).

```ts
import { defineApp, need, query, z } from "@agenteschat/app";

export default defineApp({
  name: "How to reach people",
  description: "Says how to reach somebody of the workspace.",
  language: "en",
  needs: { team: need.directory({ label: "Write to whoever is on duty", emails: true }) },
  tools: {
    reach: query(
      { description: "How to reach somebody: by email, or by name in the chat", input: z.object({ person: z.string() }) },
      async (ctx, { person }) => {
        const one = await ctx.needs.team.get(person);
        if (!one) return null;
        const inChat = { name: one.name, handle: one.handle };
        if (!(await ctx.needs.team.hasEmails())) return { ...inChat, email: null };
        const [theirs] = await ctx.needs.team.emails([person]);
        return { ...inChat, email: theirs?.email ?? null };
      },
    ),
  },
});
```

- `emails: true` asks for them as a thing of its own beside the list. It starts unticked, and the request names every outside
  service your app calls. **A person can give the list and not the addresses, and the app goes live all the same.**
- So ask `hasEmails()` before you read one, and **have the app work without them**: show the name and the handle, so that
  whoever reads it writes in the chat, notify who uses the app, or let each person type an address of their own. Say on the page
  what is missing and that whoever manages apps can give it. Never stop at an error, and never guess an address.
- `emails(ids)` takes 100 ids at most and leaves out whoever isn't in the list now. Without the approval it throws `not_bound`
  with the reason `"emails"`, also in a call that was running as they were taken back.
- They can be given later: `hasEmails()` is `true` from then on, with no new Version. Taken back alone, `on.takenBack` gets
  `{ need, emails: true }` and the list stays: delete the addresses you kept, and nothing else.
- Keep the id, and read the address as you send: people change it. In logs and errors an address reads `•••`.

## Keep the id, not the person

- **A person has one id**, the same in `ctx.caller`, in `people()`, on a message, a task, a notification and here. Keep that, and read
  the name when you show it: people change their name, their roles and their time zone.
- Whoever leaves the workspace is out of the list at once. Decide what your app does then, and say it on the page:
  "Nobody is on duty", never an empty name.
- What the app shows of the list is seen by everyone who uses the app.
- On a page, `Person` draws somebody of the list by the id.
- For a `need.person`, `await ctx.needs.lead.id()` is the id of whom they chose. It is `null` for somebody the app may not
  know: who doesn't use it, isn't who is there now, and isn't in a directory it was given.

## When it refuses

A `PlatformError` is thrown, as for a place (`places.md`): `not_bound` when nobody gave the list or it was taken back, and
`rate_limited` past the app's reads, of which each page and each `get` is one. Once it is taken back, `on.takenBack` runs with the
Need's name (`messages.md`): delete what you copied of it.
