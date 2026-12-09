# 0285. Vercel AI Gateway: one key for agents, system tasks and decisions

- Status: Proposed (draft for review; nothing built)
- Date: 2026-12-09
- Extends: ADR 0007 and 0018 (provider credentials), ADR 0087 (a provider whose models come from a list), ADR 0174 (one key, two routes), ADR 0073 (the Jev key) and its §9, ADR 0028 (judgments), ADR 0074 (the router chain), ADR 0146 (a workspace's own endpoint), ADR 0141 (usage per person)
- Relates to: upstream issues #1766, #1675, #2154; upstream PRs #1955, #2079, #1897; ADR 0283 §8 (personal keys, on `feat/personal-agents`)
- Code (to be written): providers `vercel.ts` (`createVercelProvider`, `vercelModelOf`, the list reader), `catalog.ts` (`vercel` in `PROVIDERS`), `index.ts`; engine `gateway.ts`, `router.ts` (`cheapModelForOrg`, `smallModelFor`, `SMALL_MODEL_ORDER`), `auto-model.ts`, `context/summaries.ts`, `jev-key.ts` (a third way to Jev), `judge.ts`, `router-jev.ts`, `endpoints.ts`; server `routes/app/agents.ts`, `routes/app/jev.ts`, `management.ts`; client `lib/providers.ts`; web and phone key forms and pickers; i18n

## Context

EducUp runs its own fork of agentes.chat and sends every AI call of its other apps through Vercel AI Gateway: one key per app, many makers' models, BYOK on OpenAI and Anthropic. Its policy, set in production on 2026-11-06:

- **Each model on its maker only.** `providerOptions.gateway.only` keeps OpenAI's models on OpenAI (never Azure) and Anthropic's on Anthropic (never Bedrock, Vertex or Claude on AWS).
- **Fallbacks by model.** `providerOptions.gateway.models`: `openai/gpt-6-luna` falls back to `anthropic/claude-haiku-5.5`, `openai/gpt-6.1-sol` to `anthropic/claude-opus-5.5`.
- **No reporting fields, ever.** `ai-reporting-user` and `ai-reporting-tags` headers and `providerOptions.gateway.tags` are Custom Reporting writes, billed at $0.075 per 1,000 writes (each tag and user id one write) and charged even on BYOK. Three of them per request exhausted the team's $1 monthly gateway budget on 2026-11-12, and the gateway answered 402 `quota_for_entity_exceeded` to every app. Usage is attributed by the gateway key each app uses (free) and the app's own records.
- **Decisions on OpenAI's decision model.** EducUp's MCP judge and course classifier call `openai/gpt-6-luna-decisions` through the gateway, free under its OpenAI BYOK credits.

agentes.chat can't do any of that today:

- **No gateway provider.** "Other provider" (ADR 0146) reaches the gateway's Chat Completions route, but one endpoint speaks one API, its models have no prices (every call costs 0 to budgets), no context window (all run at 200k, #2154), no pictures (#1675), and `structuredOutput: false`, which `management.ts` refuses for the router and summary models. Nothing sends `providerOptions`; the codebase uses the OpenAI and Anthropic SDKs directly, with no AI SDK.
- **System tasks stop silently on an endpoint (#1766).** `cheapModelForOrg` finds no cheap model for `custom` (`cheapModelOf` scans only `listedModels()`), returns `claude-haiku-5-5`, `summaryModelReady` finds no Anthropic key, and reflection, summaries, titles, proposal review and the judge's fallback all skip without a word.
- **Decisions only through TypeSafe or OpenRouter.** One installation key (ADR 0073) reaches `api.typesafe.ai/v1/systemone`, or OpenRouter's alpha Decisions route for an `sk-or-` key (§9). `JevCall` already takes a `baseURL`, but `apps/server/src/engine.ts` never passes one.

## What the gateway offers (read 2026-12-09)

Verified by calling the public, unauthenticated endpoints, unless marked *docs* (read from vercel.com/docs) or *inferred*.

- **Model list.** `GET https://ai-gateway.vercel.sh/v1/models`, no key: 532 models. Each has `id` (`creator/model`), `type` (`language` 329, `evaluation` 27, image, embedding, …), `context_window`, `max_tokens`, `modalities.input` (`text`, `image`, `pdf`, …), `tags` (`tool-use`, `vision`, `reasoning`, `structured-output`, `implicit-caching`, `explicit-caching`), `reasoning_options` (effort values, toggles), and `pricing` as USD per token with tiers above a prompt size, cache read and write, and service tiers. Examples: `openai/gpt-6-luna` 1,050,000 window, text, image and pdf in; `anthropic/claude-opus-5.5` 1,000,000. `GET /v1/models/{creator}/{model}/endpoints` names each provider that serves a model, with its own prices and parameters.
- **Inference routes** (*docs*): Chat Completions and Responses at `https://ai-gateway.vercel.sh/v1`, Anthropic Messages at `https://ai-gateway.vercel.sh` (the Anthropic SDK's base), all with `Authorization: Bearer <gateway key>` and `providerOptions.gateway` in the JSON body. Any model on any route; the gateway translates.
- **Routing** (*docs*): `only` is a hard filter applied to every model of the chain, free per request (the team-wide allowlist costs $0.10 per 1,000 requests). `models` lists execution-error fallbacks. `order`, `sort`, `zeroDataRetention` (free per request), `sessionId` (cache affinity), `byok` (request-scoped provider keys). `providerMetadata.gateway.routing` names `finalProvider`, `canonicalSlug` and every `modelAttempts` entry.
- **BYOK** (*docs*): team keys in the dashboard are used automatically, at no markup; a failed BYOK call is retried on Vercel's keys and billed to credits unless "Fallback to Vercel Keys" is off, which adds $0.20 per 1,000 BYOK requests. BYOK spend never counts toward gateway budgets; a budget past its limit refuses BYOK calls too.
- **Budgets and keys** (*docs*): budgets per team, project, API key and Vercel team member. `POST https://api.vercel.com/v1/api-keys` (purpose `ai-gateway`, `aiGatewayQuota`) creates a key with its own budget; a Vercel access token is needed.
- **Decisions.** Two surfaces, both taking `providerOptions.gateway`:
  - `POST /v1/decisions`, OpenAI's Decisions shape (*docs*): `input` (text, or messages with `input_text`, `input_json`, `input_image` as base64 data URLs, at most 128), `questions` as an array of `predicate`, `choice` (1 to 255 `choices`), `score` (2 to 10 `levels`); answers in question order with `probability`, `choice`, `score`, `confidence`, `probabilities`, or `{ type: "refusal" }`; `usage`; `provider_metadata.gateway.cost` and `routing`.
  - `POST /typesafe/v1/systemone`, TypeSafe's System One shape, the one agentes.chat already sends (`model`, `state`, `questions` keyed by name, `noul`, `choice`, `score`; answers keyed by name; `usage`; `provider_metadata.gateway`) (*docs*). `GET /typesafe/v1/models` answered without a key with 27 decision models, among them `openai/gpt-6-luna-decisions` and TypeSafe's own as `jev`, `jev-1.13.0`, `jev-1.14.0` (verified).
  - Decision models in the list (`type: "evaluation"`, verified): `typesafe-ai/jev` (32,000 window, text, $0.042 per million input tokens, output free), `typesafe-ai/jev-1.14.0` (text and image), `openai/gpt-6-luna-decisions` (1,050,000 window, $0.10 per million input up to 272,000 tokens then $0.20, output free; listed `modalities.input` is text only, while the docs' example sends it an image), and others (Liquid, Perplexity, Gemini, Baseten, Microsoft).
  - **Decision fallbacks** (*docs*): besides string fallbacks, one conditional entry in `models` (`{ model, when: { question, confidenceBelow } | { probabilityBetween } | any | all | atLeast }`) reruns the whole decision on another model when the first answer is unsure; both stages are billed. A language model may answer through structured output, and then Choice and Score have no confidence: the TypeSafe surface returns `confidence: 0` and `probabilities: {}` as "unavailable" and sets `x-ai-gateway-decision-fallback-triggered: true`.
  - **Reasoning effort on decision models: conflicting.** The list gives `openai/gpt-6-luna-decisions` `reasoning_options` from `none` to `max`; EducUp's production calls got `unsupported` for an effort, and public reports (github/gh-aw#76961) show a 400 for `medium`. agentes.chat never sends one to Jev today, and this design keeps it that way.
  - Decision requests use BYOK (*docs*): with EducUp's OpenAI key in the dashboard, `gpt-6-luna-decisions` bills OpenAI's credits. `typesafe-ai/jev` bills gateway credits unless a TypeSafe key is added under BYOK.

## Decision

### 1. A provider of its own, `vercel`

A catalog provider (`PROVIDERS.vercel`, label "Vercel AI Gateway", protocol `vercel`), not a variant of "Other provider" (alternatives below). Its key is a provider credential like any other (ADR 0007, `provider_credentials.provider = 'vercel'`), so the workspace default, an agent's own key, budgets, usage, the AI status and ADR 0283's personal keys work unchanged.

- **Model ids** are `vercel:<creator>/<model>` (`vercel:openai/gpt-6-luna`). The prefix, as Command Code's (ADR 0174), keeps them apart from OpenRouter's `maker/model` ids, which `modelProvider` recognizes by the slash, and from the catalog's maker ids with their own key's terms.
- **The list** is read as OpenRouter's (ADR 0087 §1, §4): `GET /v1/models`, no key, only while some workspace has a `vercel` key that isn't revoked, kept in memory beside the catalog (`setListedModels`), refreshed hourly, a failed read retried after a minute. Every field is outside data and checked. Kept: `type: "language"` with the `tool-use` tag, a known price, a window of at least 32,000 tokens; at most 2,000. `type: "evaluation"` models are kept apart for §5.
- **What a model reads and holds comes from the list.** `contextWindow` from `context_window`; output cap from `max_tokens`; `images` when `modalities.input` has `image` or `tags` has `vision`; `structuredOutput` from the `structured-output` tag; prices from `pricing` (tiers above a prompt size become `longContext`, the dearer tier wins where the catalog can't express one; a missing cache price is the input's); `reasoning` and `leastThinking` from `reasoning_options` (`none` listed: `off`; otherwise the lowest listed effort). So #2154 and #1675 never apply to this provider.
- **The key on save**: one tiny call to the cheap model (as ADR 0174 §4); a 401 is `provider_key_invalid`; a 402 (no credits, or a budget past its limit, `quota_for_entity_exceeded`) is refused in the gateway's own words, since BYOK too needs a positive credit balance.

### 2. Calls: two routes, no new SDK

As Command Code (ADR 0174 §2):

- `anthropic/*` goes to Anthropic's adapter at base `https://ai-gateway.vercel.sh` with the gateway key as Bearer, in full mode, not the compatible mode: the gateway documents images, caching (`cache_control`) and extended thinking on Messages. Its own id (`anthropic/claude-opus-5.5`) is sent; the full `vercel:` id comes back so the list prices the call. To confirm on the first real call: 1-hour cache breakpoints after 5-minute ones (Command Code's Anthropic refused them), and that Anthropic's `fallbacks` field is never sent.
- Every other model goes to the Chat Completions adapter OpenRouter uses (`createOpenRouterProvider`, `compatible: { id: "vercel", baseURL: "https://ai-gateway.vercel.sh/v1" }`), with `stream_options.include_usage`, pictures as `image_url` parts when the list says the model reads them (the flag #2079 adds for endpoints, set here from the list), and `reasoning_effort` at the nearest listed effort.
- Not the Responses route: it would carry OpenAI's opaque reasoning items, which a fallback to Claude can't read (to revisit if OpenAI's models lose quality on Chat Completions).

### 3. The workspace's routing policy

Stored on the credential (`options.gateway`, the JSON column already exists, no migration), edited where the key is:

- **`pinMakers`** (on by default): every request sends `only` = the makers of every model in its chain (`["openai", "anthropic"]` for luna → haiku). Since `only` applies to the whole chain, this pins each model to its maker as long as no listed maker serves another's model; the settings screen reads `/v1/models/{id}/endpoints` and warns when one does.
- **`fallbacks`**: a map from a model to its ordered fallbacks, sent as `models`: EducUp's `{ "openai/gpt-6-luna": ["anthropic/claude-haiku-5.5"], "openai/gpt-6.1-sol": ["anthropic/claude-opus-5.5"] }`. A fallback must be in the list and read what the primary reads (pictures, tools); the screen refuses one that doesn't.
- **`zeroDataRetention`** (off), sent per request, free.
- **Never sent, by construction:** headers matching `^ai-reporting-`, `providerOptions.gateway.tags`, `user`, quota entity ids, a regional host (`eu.` or `us.ai-gateway.vercel.sh`, a 5% surcharge). The request builder takes no such option, and a test asserts every outgoing gateway request (chat, messages, decisions) carries none of them. This is a hard rule, not a setting.
- **Which model answered.** `providerMetadata.gateway.routing.canonicalSlug` and `finalProvider` are recorded on the run's usage row, and the call is priced at the answering model's listed prices (Opus answering for Sol costs more). The gateway's own `cost` (and `marketCost`, `isByok` where present) is kept beside it for display; budgets and reservations count listed prices, so a BYOK call, which the gateway reports at no markup or zero, still counts against agent and person budgets. To confirm on the first call: where Chat Completions and Messages put `providerMetadata` in a stream.

### 4. System tasks find a model on a gateway key (#1766)

- **For `vercel`:** `organization_settings.auto_models.vercel = { small, medium, large, router, summary }`, each one of the list's models, with defaults that follow EducUp's policy: small, router and summary `vercel:openai/gpt-6-luna` (effort `none`), medium and large `vercel:openai/gpt-6.1-sol`. `cheapModelOf("vercel")` and `routerModelOf("vercel")` read them, and `vercel` joins `SMALL_MODEL_ORDER` after the makers' own keys, before Command Code and OpenRouter. So Automático, the router's small-model step, the judge's LLM fallback, summaries, reflection, titles and proposal review run on the gateway key.
- **For `custom` too** (the general fix of #1766, offered upstream on its own): `cheapModelForOrg` on an endpoint key returns that endpoint's own model by `endpointModelId`'s order (the amendment of 2026-11-14 to ADR 0146), and an endpoint model may be the router or summary model once its saved test called the tool (`check: "ok"`), since structured output on an endpoint is a forced tool; `management.ts` stops refusing it for `structuredOutput: false`. A task that finds no model says so in the AI status (`reflection: false` already exists) instead of only skipping.

### 5. Decisions through the gateway

Jev's key stays one per installation (ADR 0073). The Jev card gets a third way beside TypeSafe and OpenRouter: **Vercel AI Gateway**, with a key (pasted, or copied from a workspace's `vercel` key in one press, as §9 does for OpenRouter's), a decision model, an optional vision model and an optional fallback.

- **The wire: TypeSafe's surface first.** `jev-key.ts` sends the request it already builds (`state`, `questions` with `noul`, `choice`, `score`, `box`) to `https://ai-gateway.vercel.sh/typesafe/v1/systemone`, with the chosen model and `providerOptions.gateway`. No question is translated, and the answers come back in the shape `judge.ts` and `router-jev.ts` read. `jevViaOf` becomes a table of ways (TypeSafe, OpenRouter, gateway), each with its address, model naming, headers and error words, instead of a two-way prefix check.
- **The model**, from the gateway's decision models (`GET /typesafe/v1/models` for names, `/v1/models` `type: "evaluation"` for prices and windows). For EducUp: `openai/gpt-6-luna-decisions` with `only: ["openai"]` (BYOK, free under OpenAI's credits, 1M window) is the proposed default; `typesafe-ai/jev` is the alternative (gateway credits unless a TypeSafe BYOK key, 32k window, the latency today's 2-second router step was tuned for).
- **Never a reasoning effort** on a decision call, as today. If a model refuses a call for a field we send, the error is the model's (`jev_model_refused`, as #1955 does), not an outage.
- **Pictures and `box`** (screen reading, ADR 0073): sent only to a model whose list entry reads images (`typesafe-ai/jev-1.14.0` reads them; `gpt-6-luna-decisions`' entry says text only). To confirm on the first call: whether the TypeSafe surface forwards `assets` and `TypeSafe-Danger-Zone-Images` to a non-TypeSafe model; if not, vision and `box` stay on a Jev model, or move to `/v1/decisions` with `input_image` parts (a translation layer of its own, phase 2).
- **Calibrated judgments stay calibrated.** A fallback is native decision models only (e.g. `gpt-6-luna-decisions` → `typesafe-ai/jev`, with `only` naming both makers). If an answer came from a language model anyway (`x-ai-gateway-decision-fallback-triggered` with a `canonicalSlug` whose list type is `language`, or `confidence: 0` with empty `probabilities`), a `calibrated` request treats it as no answer and falls to the path it takes today without Jev; an uncalibrated one may use it. No conditional (`when`) fallback at first: two billed stages and two latencies per unsure answer, to consider once usage shows how often answers are unsure.
- **Timeouts per model.** The router's 2-second Jev step and the judge's 2 and 6 seconds were set for TypeSafe; a gateway model's timeout is the card's setting (default 2 s for Jev models, 5 s for others), so a slow first call falls to the next step rather than holding a reply. To measure on the first calls.
- **Usage** rows name the provider that answered (`vercel`, with `routing.finalProvider`) instead of the hard-coded `typesafe` (`judge.ts`, `jobs.ts`, `jevMonth`), and the cost is `provider_metadata.gateway.cost` (a string in USD), else the listed price.
- **Through the same seams.** The `Judge` and `RouterStrategy` interfaces don't change; only the client under them does. Smart routing on a gateway key means the router chain of ADR 0074 with each step on the gateway: Jev's step on the decision model above, the small-model step on §4's router model.

### 6. "Other provider" gets what it lacks, for every endpoint

Independent of the gateway, and useful to anyone on a self-hosted gateway, LiteLLM, vLLM or Ollama:

- **Pictures:** upstream PR #2079 (a "Reads images" box per endpoint model, ticked from the list where the list says so, pictures as `image_url` parts on Chat Completions and image blocks on Messages). Adopted as is.
- **Context windows:** upstream PR #1897 (closes #2154; a window typed or read from the list, else the catalog's by name, else 200k), preferred over #871, which adds only the typed field. Adopted as is.
- **System tasks:** §4's `custom` part.

### 7. Upstream PR #1955 ("Jev at any provider of the System One API", ADR 0073 §11)

Its +38,121 lines are 33,774 of a Drizzle snapshot (`0402_snapshot.json`), about 1,500 of engine, server and web code, and i18n in 14 languages. It stores a Jev target (provider, address, model, vision model, price) in `instance_secrets.options` and turns `jev-key.ts` into a table of presets (OpenCode Zen and Go, Command Code, Cloudflare, an address of one's own), with a real call before saving. That is §5's shape. Its migration is numbered `0402_jev_target`, a number `main` already uses, so it needs renumbering and a rebase; it is open and unreviewed.

- **Build on it, don't fork it.** §5 is one more preset in #1955's table: address `https://ai-gateway.vercel.sh/typesafe/v1`, model list from `/typesafe/v1/models` (`{ models: [{ name }] }`), prices from `/v1/models`, plus what a preset of its own needs: `providerOptions.gateway` with `only`, the calibrated-sentinel rule and the no-reporting test. *Inferred, not tried:* its "address of one's own" would already reach the gateway with Bearer auth, if it parses `{ models: [{ name }] }` and lets the model be `openai/gpt-6-luna-decisions`.
- **If #1955 stalls,** the minimal way stands alone: `via: "gateway"` in `jev-key.ts`, a base URL and model threaded through `engine.ts` (`JevCall.baseURL` exists already), the key in `instance_secrets` as today, and the model in its options. About one file of engine code, its tests and the card.
- Not cherry-picked into `next`: our fork takes features through upstream pull requests (FORK.md), and a second copy of the same migration would conflict when upstream lands it.

### 8. Personal agents' keys (ADR 0283 §8, option 3)

- **A person's own key:** a `vercel` credential with `owner_user_id` is a personal key like any other provider's. Nothing gateway-specific.
- **The workspace's key with a budget per person:** works as written, counted in `person_usage_months.personal_nano_usd` from listed prices (§3). Listed prices matter here: under BYOK the gateway reports no markup, and its own budgets never count BYOK spend, so the gateway can't enforce a person's cap; agentes.chat must.
- **Not now:** one gateway key per person, created through Vercel's API with `aiGatewayQuota`, would attribute and cap each person at the gateway without any reporting field. It needs a Vercel access token on the server and still doesn't cap BYOK spend. A later option.

## Consequences

- One gateway key runs agents, Automático, system tasks and (copied to the Jev card) decisions, with EducUp's pinning and fallbacks, and calls priced from the list.
- The gateway's list (532 models) is outside data, read hourly while a key exists; a model it stops listing fails its agent's next run with `run.model_unlisted`, as OpenRouter's.
- Pickers list some models two or three times (Claude's key, OpenRouter, Command Code, the gateway), each under its provider.
- A fallback that answered is visible on the usage row and priced at its own rates. A workspace can't tell the gateway "fall back only on outages, not on refusals"; the gateway decides what fails.
- With "Fallback to Vercel Keys" on (the default, and free), a BYOK call that fails is retried on Vercel's keys and billed to gateway credits, inside the team budget. Off, each BYOK request costs $0.20 per 1,000 and a failed key fails the call. The ADR leaves it on.
- Calibrated judgments never rest on a language model's guess, at the cost of falling back to today's non-Jev behavior when the decision model fails.
- Upstream gets three separable pieces: the `vercel` provider, the `custom` system-task fix, and the gateway preset on #1955.

## Rollout (phased pull requests)

Each from `main`, offered upstream and merged into `next` (FORK.md). Phase 1 pieces run in parallel.

| # | Pull request | Depends on | Covers |
|---|---|---|---|
| 1a | `feat(providers): vercel ai gateway provider` (list reader, ids, two routes, request builder with `only` and `models`, no-reporting test, key check, served-model pricing) | none | goal 1, 4 (for the gateway), 5 |
| 1b | `fix(engine): system tasks find a model on an endpoint key` (§4 `custom`) | none | #1766 |
| 1c | adopt #2079 and #1897 into `next` (merge their branches; help review upstream) | none | #1675, #2154 |
| 1d | `feat(engine): jev through vercel ai gateway` (§5 as a #1955 preset, or the standalone `via` if #1955 stalls) | #1955 or none | goal 2 |
| 2a | `feat(web,mobile): vercel ai gateway key, routing and fallbacks` (key form, policy screen with the endpoints warning, pickers, i18n) | 1a | goal 1, 5 |
| 2b | `feat(engine): system tasks and automático on a gateway key` (§4 `vercel`, `SMALL_MODEL_ORDER`, `auto_models.vercel`) | 1a | goal 3 |
| 2c | `feat(web): the jev card's gateway option` | 1d | goal 2 |
| 3 | EducUp deploy: a gateway key `educup-agentes-chat-production`, its secret in Secrets Manager, set in Settings and the Jev card, `DIVERGENCE.md` if anything stays fork-only | 2a, 2b, 2c | rollout |

First real calls to make before 2a lands (each answers a "to confirm" above): a streamed Chat Completions and Messages call with tools, an image and a fallback (where `providerMetadata` arrives, 1-hour cache breakpoints); `systemone` on `openai/gpt-6-luna-decisions` with `noul`, `choice`, `score`, `box` and an asset; its latency; and the dashboard's request log showing `reportingWriteCost` 0 for each.

## Alternatives considered

- **Extend "Other provider" with gateway fields.** It would need a list with prices, windows and modalities, two API routes for one endpoint, `providerOptions`, served-model pricing and Automático picks: a provider in all but name, inside a form meant for any server. #2079 and #1897 still land for the endpoints that need them.
- **The AI SDK with `@ai-sdk/gateway`.** Its `decide` and `gateway.decisionModel` would serve decisions natively, but the codebase has no AI SDK; adding it for one provider means a second adapter stack beside the OpenAI and Anthropic SDKs.
- **Responses for OpenAI's models.** See §2.
- **`/v1/decisions` instead of the TypeSafe surface.** The documented choice for new code, and the only one sure to carry images to `gpt-6-luna-decisions`; but every question would be translated (`noul` → `predicate` with its criteria in the instructions, `choice` criteria → `choices`, `score` criteria → `levels`, answers from an array back to a map) and `box` checked. Kept as phase 2 if the TypeSafe surface falls short.
- **Virtual models** (the gateway's `vmc/…` with routing stored in the dashboard). Policy would live outside the repo and the app, invisible to a workspace's admin; EducUp chose routing in code on 2026-11-06.
- **A decision fallback to a language model.** It loses calibration (§5).
- **Reporting tags for per-agent or per-person attribution.** Costs per request even on BYOK; ruled out (§3).

## References

Vercel AI Gateway docs, read 2026-12-09: provider options, model fallbacks, decision fallbacks, the Decision modality, the OpenAI-compatible Decisions API, the TypeSafe-compatible API, BYOK, budgets, pricing, SDKs and APIs, models and providers. Public endpoints called: `GET https://ai-gateway.vercel.sh/v1/models`, `GET …/v1/models/openai/gpt-6-luna-decisions/endpoints`, `GET …/typesafe/v1/models`.
