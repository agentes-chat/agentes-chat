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
- **Nobody's email address, photo, status or presence.** A Version that says `emails: true` waits and doesn't go live. For an
  address, ask the person for it, or let the app notify them (`notifications.md`).
- Agents aren't in it.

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
