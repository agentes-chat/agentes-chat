# Contributing to agentes.chat

Thanks for your interest. This document covers running the code, the checks a pull request must
pass, the conventions that matter, and how contributions are licensed.

## Where things happen

- **Questions and ideas:** [GitHub Discussions](https://github.com/agentes-chat/agentes-chat/discussions).
- **Bugs and concrete feature requests:** issues (please use the issue forms).
- **Security problems:** never a public issue. See [SECURITY.md](SECURITY.md).

## Run it for development

You need [Bun](https://bun.sh) (the version in `packageManager` in `package.json`) and a PostgreSQL
15 or newer database with the pgvector extension available.

```sh
bun install
cp .env.example .env   # set DATABASE_URL and AGENTES_SECRET (openssl rand -base64 48)
bun run dev
```

`bun run dev` starts the server on port 3000, which applies the migrations at start, and the web
app on Vite at http://localhost:5173, which passes `/api` and the WebSocket to the server. Open
http://localhost:5173 and create an account: the first one owns the instance. Model keys are added
per organization in the app (**Settings → API keys**), not in `.env`.

Give development a database of its own, never a production one. To run the production image
instead, build it and start it with the compose file ([SELF_HOSTING.md](SELF_HOSTING.md), "From
source"). The phone app builds in the Android and iOS workflows ([apps/mobile/README.md](apps/mobile/README.md)) and the
desktop app (macOS, Windows and Linux) in the Desktop workflow (`.github/workflows/desktop.yml`).

## Checks

Opening or reopening a pull request, or pushing to its branch, triggers [CI](.github/workflows/ci.yml)
when the pull request has no merge conflicts. CI selects its jobs by the files changed.
For pull requests from forks, GitHub may ask a maintainer to approve the run before the checks can start.

If your pull request enters the merge queue, CI checks it again with the latest `main` and any pull
requests ahead of yours. The combined changes determine which jobs run.

CI also builds and checks the catalog if a change selects the `shared`, `web`, `mobile`, `desktop`
or `catalog` group. The web and phone screenshot workflows each take pictures when their paths match
and the pull request has the `pictures` label. See the [catalog guide](tools/catalog/README.md).

| Check | Command |
| --- | --- |
| Lint and format (Biome) | `bun run lint` (`bun run format` fixes what it can) |
| `apps/` and `packages/` never import Cloud or `ee` code; comments and docs cite ADRs, not the maintainers' private notes | `bun run check:boundaries` |
| No npm dependency under GPL, AGPL, a source-available or proprietary license, or none | `bun run check:licenses` |
| Typecheck | `bun run typecheck` |
| Build | `bun run build` |
| Migrations match the schema | `bun run db:generate <name>` creates nothing |
| Tests | `bun test <paths>` |
| No secrets in the history | gitleaks, with `.gitleaks.toml` |

`bun run ci:local` runs the checks in the table and prints a PASS/FAIL summary. It needs `shellcheck`
and `gitleaks` installed.

Tests use in-memory PGlite and a fake model provider. They run without `.env`, Docker or network access.
CI and `ci:local` run the browser-DOM suite (`apps/web`, `packages/ui`) with Bun's `--parallel` flag
so each file gets a fresh JavaScript global environment. Both run the new event dialog tests separately
with `RUN_NEW_EVENT=1 bun test --timeout 20000 apps/web/test/new-event.test.tsx`.
Backend tests (`apps/server` and packages such as `packages/engine`) and phone and desktop tests
(`apps/mobile/test`, `apps/desktop/test`) run separately from the DOM suite. To run a single file,
pass its path to Bun, as in `bun test ./packages/engine/test/router.test.ts`.

CI also boots the image with `docker-compose.yml` when the workflow selects the `shared`, `backend`,
`web` or `docker` group.

## Conventions that matter

- **Migrations are immutable.** Change the schema in `packages/db/src/schema`, then run
  `bun run db:generate <name>`. A committed migration never changes; a fix is a new migration.
  An index of a table written all the time (`outbox`, `agent_run_steps`) is declared with
  `.concurrently()`, so that building it holds no write. Its migration runs outside a transaction,
  and all of it runs again after a failure: by hand, give its other statements `IF NOT EXISTS` and
  put a `DROP INDEX CONCURRENTLY IF EXISTS` before each concurrent build (`migrateInSteps` in
  `packages/db/src/client.ts`), with its `-- deploy-safe:` comment on the line before
  (`bun run check:migrations`). Generate such an index in a migration of its own: nothing else in
  that migration is undone on a failure either. Not on `messages`: Postgres builds no index
  concurrently on a partitioned table.
- **Environment variables** are declared only in `packages/config/src/schema.ts`. Then run
  `bun run docs:env`, which regenerates `.env.example`.
- **Drizzle operators** come from `@agenteschat/db`, never from `drizzle-orm` directly.
- **The edition boundary:** `apps/` and `packages/` never import `ee` or Cloud code. Cloud-only
  behavior plugs in through `AgentesModule` and adapters
  ([ADR 0002](docs/adr/0002-editions-and-modules.md)).
- **Every tenant-owned table has `org_id`** (a test enforces it).
- **Model calls go through the Model Gateway** (`packages/engine/src/gateway.ts`), which checks the
  budget first and records tokens and cost per agent and organization. Keys never reach a client.
- **User-facing text** goes through `packages/i18n` (`en.ts` and `pt-BR.ts`); the phone app keeps
  its own keys in `apps/mobile/src/i18n`.
- **Decisions** that shape the code are recorded in [docs/adr](docs/adr).

## Changing the UI

The product has its own design system: screens are built from its kit, never from generic components. The rules live
beside the code, each naming the check that enforces it: [AGENTS.md](AGENTS.md), then
[packages/ui](packages/ui/AGENTS.md) (the kit and its tokens), [apps/web](apps/web/AGENTS.md) (screens, the counters
that may only go down, the layout checks), [apps/mobile](apps/mobile/AGENTS.md) and
[apps/desktop](apps/desktop/AGENTS.md). `bun scripts/ui-check.ts <files>` prints what a web change adds against them.
A pull request that changes a screen fills in the template's UI section: the screens and the phone or web twin.

## Pull requests

- Open an issue or a discussion before a large change, so we agree on the direction first.
- Commit messages and PR titles follow [Conventional Commits](https://www.conventionalcommits.org),
  with a scope where one fits: `feat(web): …`, `fix(engine): …`, `docs: …`.
- Keep pull requests focused, and add or update tests where behavior changes.

## Licensing of your contribution

- agentes.chat is AGPL-3.0-only ([LICENSE](LICENSE)). A package published under MIT says so in
  its own LICENSE, and contributions to it are MIT: today that is the setup CLI, `packages/setup`
  (`@agenteschat/setup`).
- Contributions require accepting our [Contributor License Agreement](CLA.md) (CLA). The CLA bot
  asks in a comment on your first pull request, and you accept by commenting with the sentence it
  gives; after that it covers your later contributions too. There is no DCO sign-off. The bot goes
  by each commit's author, so commit with an email linked to your GitHub account. A commit that a bot or
  an AI tool authored under its own account has nobody to accept for it: make yourself its author.
- You keep the copyright in your contribution. It is licensed to everyone under the license of the
  code it goes into: here AGPL-3.0-only together with the additional permission under section 7
  for app stores (at the top of [NOTICE](NOTICE)), so your code ships in the phone and desktop
  apps like the rest. Through the CLA you also grant AGENTESCHAT, LLC, which maintains
  agentes.chat, the right to license it on other terms, commercial ones included
  ([COMMERCIAL.md](COMMERCIAL.md), [ADR 0180](docs/adr/0180-dual-licensing-and-cla.md)).
- Contributing for your employer: make sure it allows you to. If you accept the CLA on behalf of a
  company, you need to be able to bind it, and it then covers the company's contributions.
- Submit only your own code, or code under MIT, BSD, ISC, Apache-2.0 or MPL-2.0 (whole files, with
  their notices). Never GPL, AGPL, unlicensed or proprietary code.
- AI-assisted code is fine. You answer for its origin.

## Names and logos

Forks need their own name, logo, app icon and bundle ID. See [TRADEMARKS.md](TRADEMARKS.md).

## Code of conduct

Everyone participating is expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
