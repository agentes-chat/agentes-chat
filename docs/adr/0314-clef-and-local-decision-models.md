# 0314. Clef and local decision models behind Jev's questions

- Status: Accepted
- Date: 2026-12-15
- Amends: ADR 0073 (whose key Jev's calls use), ADR 0028 §0 (the judge's service)
- Code: `packages/engine/src/jev-key.ts` (`jevEndpoint`, `JevEndpoint`, `callJev`, `jevCost`), `packages/engine/src/judge.ts` (`createJevJudge`), `packages/engine/src/router-jev.ts`, `packages/engine/src/jobs.ts` (`messageRouter`), `packages/config/src/schema.ts` (`JEV_PROVIDER`, `JEV_BASE_URL`, `JEV_MODEL`, `JEV_ROUTER_MODEL`, `JEV_MEMORY_MODEL`, `JEV_VISION_MODEL`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`), `apps/server/src/engine.ts`, `apps/server/src/routes/app/jev.ts`, `apps/web/src/components/ai/Jev.tsx` (`ServerSteps`)

## Context

Jev answers the server's small questions: who answers a message nobody @mentioned, the judge's calls (stops, hand-offs, memory, mentions) and where a target is on a screenshot. Each is one request with a `state` and typed questions (`noul`, `choice`, `score`, `box`), answered with calibrated probabilities. Only TypeSafe answered them, so a self-hosted server that wanted them had to send its messages to TypeSafe and pay for it.

Cloudflare's Clef and Clef-flash are open-weight decision models (Apache 2.0) that speak the same API for text (`noul`, `choice`, `score`): Cloudflare runs them on Workers AI (`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/{model}`, its answer wrapped in `{ result, success }`), and Ollama serves them at `POST /v1/systemone` on its own port with no key, as does any server that speaks Jev's API.

## Decision

1. **One choice of who answers:** `typesafe` (the default, as before), `cloudflare` or `local`. Every caller (the router's Jev step, the judge) gets the same `JevEndpoint`: its URL per model, its default models, whether it takes a key, and its price per input token. Nothing else in the product knows which one answers.
2. **The same questions, unchanged.** Clef reads Jev's text requests as they are. A Workers AI answer is unwrapped before it is read.
3. **Models.** TypeSafe keeps its pinned releases, one per purpose: `JEV_MODEL` (`jev-1.16.0`), `JEV_ROUTER_MODEL` and `JEV_MEMORY_MODEL` (`jev-1.14.0`). Those two pins come from Jev's own evals, so they are ignored on the other services, where one model answers every text question: `JEV_MODEL`, by default `clef-flash` (Cloudflare: the faster one fits the router's 2 s wait) or `clef` (Ollama's tag). Workers AI runs `clef-flash`, `clef`, `clef-2` and `clef-omni` and refuses any other name, so another one is refused at boot and in Settings.
4. **No vision on Clef.** Clef takes pictures in `images`, not in Jev's `assets`, and has no `box` question, which is how computer use and comments find a target on a picture. So Clef has no vision model: nothing with an image is sent to it, `JevKey.sees` is false, and those callers do what they do on a server without Jev's images. `JEV_VISION_MODEL` defaults to `jev-1.16.0` on TypeSafe, is ignored on Cloudflare, and with `JEV_PROVIDER=local` turns vision on for a server that does take Jev's images and `box`. A local server chosen in Settings has no vision: the variables name models for the service the environment chose. TypeSafe's preview header goes only to TypeSafe.
5. **Made in Settings or in the environment.** The installation's owner picks in Settings › AI accounts, beside TypeSafe and OpenRouter: Clef on Cloudflare (account ID and API token) or a server of their own (address and model, any server that speaks Jev's API, Clef or not). Each is checked with one tiny call first, then sealed in the same `instance_secrets` row as Jev's key (the JSON of the choice, under the same envelope): one row holds one choice, so picking one replaces the others and no migration is needed. Every call reads it (`JevKey.endpoint`). `JEV_PROVIDER` set to `cloudflare` or `local` wins and makes the card read-only, as `TYPESAFE_API_KEY` does; Cloudflare's token is then `CLOUDFLARE_API_TOKEN`, with `CLOUDFLARE_ACCOUNT_ID`, both required at boot. Unset, the owner's choice decides, TypeSafe until there is one. A local server takes no key. The key's skip rules (ADR 0073 §5) apply to all three: a refused token is skipped for 30 minutes, a local server that is down for 60 s after three failures, and the next step decides meanwhile.
6. **Settings › AI accounts names who answers:** its mark (Cloudflare's, or the server stacks of a server of one's own), the token's last 4 or the address, the model and the month's use. A server of one's own that stops answering reads "Not answering" with Check again.
7. **Usage rows name who answered** (`provider` `typesafe`, `cloudflare` or `local`). TypeSafe costs $0.042 per million input tokens and Workers AI charges by model (Cloudflare's pricing page, 2026-12): $0.038 for `clef-flash`, $0.24 for `clef` and `clef-2`, $0.15 for `clef-omni`; a local server costs nothing.

## Consequences

- A self-hosted server can keep every decision on its own network: `JEV_PROVIDER=local` with Ollama and `ollama pull clef`.
- Clef's calibration is Cloudflare's, not TypeSafe's: the thresholds tuned on Jev's evals (`ROUTER_MIN_SCORE`, `ROUTER_MENTION_THRESHOLD`, the judge's) are kept, and the evals take the same endpoint to measure it.
- A local model on a CPU may miss the 2 s `JEV_TIMEOUT_MS`: the next step decides, as when Jev is slow. Raise the timeout for a slow server.
- An agent on a server that uses Clef finds what it looks for on a screen by the screen's text alone.
- The setup CLI still asks for a TypeSafe key only.

## Alternatives considered

- **Mapping `assets` to Clef's `images`.** Yes or no questions over a picture would work, but finding a target would still need `box`. Half of vision is harder to reason about than none. It can come when a question over a picture is worth it alone.
- **Clef as a chat model in the catalog.** It answers no text: only typed questions. Behind Jev's questions it does what it was made for.
- **Only the environment, like `LOCAL_SPEECH_URL`.** First built that way, but an owner who set up Jev in Settings should find the other answers there too, beside TypeSafe and OpenRouter, without a restart.
