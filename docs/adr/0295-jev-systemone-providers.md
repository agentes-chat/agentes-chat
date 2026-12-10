# 0295. Jev on a third-party server that speaks the systemone protocol

- Status: Accepted (built: the provider table, the channel, its configuration, the owner's routes and screens, and their tests. Not yet done: refitting the thresholds for a local model, which needs `eval:router` run twice, against TypeSafe's answers and the provider's)
- Date: 2026-12-10
- Amends: ADR 0073 (Jev's key and its channels), ADR 0074 (the router's Jev step), ADR 0294 (the channel switch and its default)
- Code: `packages/db/src/schema/jev-providers.ts`, `packages/engine/src/jev-providers.ts`, `packages/engine/src/jev-key.ts` (`JevProviderChannel`, `setJevProvider`, `ProviderNoVisionError`, the provider branch of `systemOne`), `packages/config/src/schema.ts` (`JEV_CHANNEL`, `JEV_PROVIDER_*`), `apps/server/src/engine.ts`, `apps/server/src/routes/app/jev-providers.ts`, `apps/web/src/components/ai/JevProvider.tsx`

## Context

Jev is TypeSafe's decision model: it answers `noul`, `choice` and `score` questions with calibrated probabilities, and the router, the judge and the jobs act on those answers (ADR 0073, ADR 0074). Its calls go out through one place, `systemOne()` in `packages/engine/src/jev-key.ts`, in TypeSafe's own protocol: `{state, questions, assets}` to `POST /v1/systemone`.

Two channels were already there: TypeSafe's own API, and OpenRouter's Decisions route with an OpenRouter key (ADR 0073 §9). ADR 0294 added a third for a provider that speaks only `POST /v1/chat/completions`, with an adapter that translates the request and the answer.

A fourth kind of provider appeared: one that speaks TypeSafe's protocol natively and is not TypeSafe. Laya's own `laya-serve` (Apache-2.0) answers `POST /v1/systemone` with TypeSafe's own shapes — `{state, questions}` in, `answers` with `noul`, `choice`, `probabilities`, `score`, `confidence` and `usage` out — so a Jev client switches by changing its base URL and key. LiteLLM's route is the same shape. Such a server is wanted by an installation that cannot or will not call TypeSafe: a model of its own, an in-house network, or a provider the operator chooses.

Three ways to reach it were weighed.

1. **Call it natively (chosen).** The address and the model are the provider's own; the request and the answer are TypeSafe's own shapes. No adapter, no translation, nothing lost.
2. **Reuse the compatible channel (ADR 0294).** The cheapest by far, and the wrong tool: a chat model answers the question in prose and a parser reads a number out of it. The probabilities stop being calibrated, the `box` answers and the images are lost, the router's step asks five to eight questions at once and a chat model answers them together, and the latency doubles. That channel exists for a provider that speaks no other protocol; this one speaks the right one.
3. **The address in the environment only.** That answers the operator's need and not the user's: the installation's owner cannot change it without a shell and a restart.

So the provider is called natively, and the owner configures it in the product.

## Decision

1. **A fourth channel, beside the others.** `JevVia` and `usage_records.channel` gain `systemone`. The provider branch of `systemOne()` posts TypeSafe's own request to `{baseURL}/v1/systemone` and reads the answer as written: no adapter, no calibration of our own, no loss of `box`.
2. **The provider is the installation's own.** One table, `jev_providers` (migration 0420): its name, its address, the model it answers with, its sealed key, and which one of them is in use. It has no `org_id`: every workspace on the server is decided by it, as by `instance_secrets` before it (the exemption is in `packages/db/test/schema.test.ts`).
3. **The owner adds it in Settings.** `apps/server/src/routes/app/jev-providers.ts` reads and writes it, and only the installation's pinned owner may: 404 for everyone else, and never on agentes.chat's own servers, as with the Jev key (ADR 0073 §8). The screen is Settings › AI accounts › Usage, under Jev's own card: the list, a form (name, address, model and, when it wants one, the key) and, for each one, a check, an activation and a removal.
4. **The key is the provider's own, and it may be none.** Laya's own server wants no key at all, so the key is optional and the request carries no `authorization` header without one. A key that is written is sealed like every other secret (ADR 0007) and never returned; only its last four characters are shown. A save that leaves the key out keeps the one already sealed, so changing the model does not mean pasting the key again.
5. **The installation's own key never travels to a third-party address.** On the provider channel the call carries the provider's key only; TypeSafe's or OpenRouter's key stays on TypeSafe's or OpenRouter's host. The key view says so (`source: "provider"`), so no screen shows a key that is not used.
6. **The address is the operator's own, so the outbound guard does not see it.** `net-guard.ts` guards the addresses a workspace names (connectors, webhooks). This one is the installation's owner naming their own server, the same trust as the environment's addresses.
7. **Which channel wins.** `JEV_CHANNEL=openai-compatible` keeps ADR 0294's adapter. `JEV_PROVIDER_BASE_URL` (with `JEV_PROVIDER_MODEL`) names a provider in the environment, and it is the one used. Otherwise the provider the owner saved and left in use is the channel. `JEV_CHANNEL=typesafe` pins TypeSafe's own API and ignores both, so one variable rolls every third-party channel back. The default (`auto`) is the old path when the owner has added none.
8. **A swap needs no restart.** The provider is read from the database at most once a minute, as the saved Jev key is, so the owner can change it in Settings and the next call goes there.
9. **The check is a real call.** `POST /api/app/jev/providers/{name}/check` asks the provider one small question (about 50 tokens) and reads the answer with the same rules as any Jev key (ADR 0073 §4, §5): a refused key is `invalid`, a limit is a limit, an outage is an outage.
10. **Usage rows keep saying `typesafe`.** As in ADR 0294 §7, so the month's statistics keep counting these calls; `usage_records.channel` says where the call really went.

## Consequences

- A local model is not TypeSafe's: its probabilities are on its own scale, so the thresholds (`STEER_SURE`, `ELSEWHERE_SURE`, `MENTION_WAKE_THRESHOLD`, `DEEP_MENTION_THRESHOLD`) are TypeSafe's calibration and have to be refitted for the model in use. Nothing is refitted here: `eval:router` run twice, against TypeSafe's answers and the provider's, is what shows the difference.
- `box` answers and images need a provider that has them. A model that cannot take an image is not asked to: a request that carries one, or asks a `box`, fails before anything is sent (`ProviderNoVisionError`) and `jevVisionUsable()` is false on this channel, so the screenshot path stays off and the non-visual path takes over, as ADR 0294 §4 does for the compatible one.
- A provider may say how sure an answer was in its own word. Laya's gateway adds `answer_confidence` beside `confidence`, and only the first is the share the pick got: a measured `choice` carried `confidence: 0.21`, `answer_confidence: 0.67` and `x_jev_confidence: 0.50` while its probabilities said `0.6666`. Since the router and the judge read `confidence` as that share (`social.react` needs 0.5, `best.confidence` the tie-break's 0.9), `callJev()` puts `answer_confidence` in `confidence`'s place for the answers that chose one of our options (`choice`, `score`), leaves a `noul` answer's numbers as written — its `confidence` is the other side of its `noul` — and changes nothing on TypeSafe's channel, which sends no such field. `x_jev_confidence` is left for the refit above.
- One provider at a time: the one in use is the channel, and the others are kept for a swap.
- The address is the owner's own: a server that answers slowly answers slowly for every workspace on the installation, and the installation's own timeout (`JEV_PROVIDER_TIMEOUT_MS`) is what the next step waits for.
- Not done: the refitted thresholds, a fitted calibration, and a run against a real `laya-serve` (the protocol, the channel and the field mapping above were measured against an internal deployment behind a gateway, which answers in 50–90 ms on the same shapes).
