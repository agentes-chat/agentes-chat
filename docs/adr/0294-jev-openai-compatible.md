# 0294. Jev through an OpenAI-compatible provider

- Status: Accepted (built: the adapter, the channel switch, its configuration, the usage rows' channel and its tests. Not yet done: fitting `JEV_COMPAT_CALIBRATION` against a real provider, which needs `eval:router` run twice on that provider's answers)
- Date: 2026-12-09
- Amends: ADR 0073 §9 (Jev through OpenRouter is one of three channels now), ADR 0013 (the router's Jev step), ADR 0028 (the judge's probabilities)
- Code: `packages/engine/src/jev-compat.ts`, `packages/engine/src/jev-key.ts` (`setJevCompat`, `jevChannelOf`, `jevVisionUsable`, the third branch of `systemOne`), `packages/engine/src/judge.ts`, `packages/engine/src/jobs.ts`, `packages/engine/src/gateway.ts` (`recordExternalUsage.channel`), `packages/db/src/schema/runtime.ts` (`usage_records.channel`), `packages/config/src/schema.ts` (`JEV_CHANNEL`, `JEV_COMPAT_*`), `apps/server/src/engine.ts`

## Context

Jev's calls all go out through one place (`jev-key.ts`'s `systemOne()`), in TypeSafe's own protocol: `{state, questions, assets}` to `POST /v1/systemone`, or the same body to OpenRouter's Decisions route with an OpenRouter key (ADR 0073 §9). Both speak that protocol, so nothing above them changes.

A third-party provider that only offers `POST /v1/chat/completions` cannot be called that way. The question was whether to ask such a provider to implement `systemone`, or to adapt at our end. The protocol shape decides the cost: a passthrough provider compatible with `systemone` is a few days of configuration, while one that only speaks chat needs an adapter (the estimate was 13-20 person-days), because three things do not survive the translation.

1. **Probabilities.** `noul` from Jev is a calibrated estimate; callers act on it against fixed thresholds (`STEER_SURE`, `ELSEWHERE_SURE`, `MENTION_WAKE_THRESHOLD`, the router's `needsAgent` and per-agent scores). A chat model writes a number, which is not calibrated the same way.
2. **Images and boxes.** `box` answers come from Jev's vision model; a chat provider's model may not take images at all, and its coordinates are not Jev's semantics.
3. **Latency.** Jev answers inside 2 s; a chat model usually does not, and the router's step waits on that.

## Decision

1. **An adapter behind the same call.** `packages/engine/src/jev-compat.ts` is a pure layer: `buildPrompt` and `answerSchema` turn `{state, questions, assets}` into a chat request (questions before the state, the state as written, a `json_schema` response format, `temperature: 0`), `readAnswers` turns the model's JSON back into TypeSafe's `answers` (`noul`, `choice`, `probabilities`, `score`, `confidence`, `box`), `compatUsageOf` maps its usage, and `systemOneCompat` sends it and returns what `systemOne()` returns. So `judge.ts`, `router-jev.ts`, `jobs.ts` and the billing are unchanged: they call `callJev` and read `{model, answers, usage}`.
2. **One switch, and the default is the old path.** `JEV_CHANNEL=openai-compatible` turns it on; `typesafe` (the default, and what an unset variable means) leaves `systemOne()` exactly as it was. `setJevCompat(null)` is the same rollback in a running process. The second gate is `ROUTER_STRATEGY=llm`, which skips Jev in the router altogether.
3. **Probabilities are not trusted until fitted.** `noul` goes through `sigmoid(a·logit(p)+b)` with `JEV_COMPAT_CALIBRATION` (`a,b`, fitted by running `eval:router` against the provider and comparing with TypeSafe's answers). A judgment that acts on a real probability (`request.calibrated`: memory consolidation, which ADR 0028 requires a calibrated judge for) fails before anything is sent while `JEV_COMPAT_CALIBRATED` is `off` (the default) or no `(a,b)` is set, and its caller does what it did before Jev. `choice` and `score` are read as written. Until that fit exists, this channel is for the judgments that only need a pick.
4. **Images need a model that takes them.** With no `JEV_COMPAT_VISION_MODEL`, a request that carries an image or asks a `box` fails before anything is sent (`CompatNoVisionError`), and `jevVisionUsable()` tells the engine so nothing sends screenshots to the judge on this channel: the non-visual path takes over, as it does without a Jev key.
5. **Its own wait and its own price.** `JEV_COMPAT_TIMEOUT_MS` (4 s by default, against Jev's 2 s) and `JEV_COMPAT_INPUT_NANO_USD` / `JEV_COMPAT_OUTPUT_NANO_USD` (nano-USD per token) replace the hardcoded 42 nano-USD per input token and free output. A provider that reports what it charged (`usage.cost`, or OpenRouter's `cost_details.upstream_inference_cost` on top) is believed over the configured price.
6. **The key is the installation's, as always.** `JEV_COMPAT_API_KEY` is called with when set, else `TYPESAFE_API_KEY` or the key saved in Settings. It travels only in the `authorization` header, never in a body or a log.
7. **Usage rows stay `typesafe`, with the channel beside it.** `usage_records.provider` keeps saying `typesafe` so `jevMonth` and the platform's monthly spend keep counting these calls (changing it would zero the month's statistics), and the new nullable `usage_records.channel` says where the call really went: `typesafe`, `openrouter` or `openai-compatible`. The migration adds a nullable column, so a running version's inserts and reads are unaffected (`check:migrations`).
8. **The answer cache knows the channel.** `caches.jevAnswers` (15 minutes, per process) keys on the channel and its calibration as well as the model, state and questions, so switching channel or refitting does not serve the other channel's answers.
9. **Errors read like TypeSafe's** (ADR 0073 §4, §5): 401 and 403 not accepted, 402 or credit words out of credit, 429 a limit with its `retry-after`, 5xx an outage, and 400/404/413/415/422 or an answer that is not JSON the request's own fault, which says nothing about the key. Our own deadline passing says nothing either: the request was slow, not the provider down.

## Consequences

- A provider that only speaks chat can serve Jev's calls, at the cost of the calibration: until `(a,b)` is fitted and `JEV_COMPAT_CALIBRATED` is `on`, everything that acts on a probability is refused there and falls back.
- The router's thresholds (`ROUTER_MIN_SCORE`, `ROUTER_MENTION_THRESHOLD`) were tuned on Jev's numbers. They need a second look after the fit: a chat model's scores are shaped differently even after stretching.
- Latency is the largest unknown. A chat model's answer may not fit the router's step; `JEV_COMPAT_TIMEOUT_MS` is the knob, and past it the next step decides as without Jev.
- The adapter is one file of pure functions with its own tests, so the TypeSafe and OpenRouter paths are untouched: leaving `JEV_CHANNEL` out is the rollback.
