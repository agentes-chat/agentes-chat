# 0285. Vercel AI Gateway as a model provider

- Status: Accepted for the language provider and its routing policy. Decisions and system-task defaults are proposed follow-ups.
- Date: 2026-12-09
- Extends ADR 0007 and 0018 (provider credentials), ADR 0087 (models from a list), ADR 0174 (one provider, two protocols), ADR 0073 (Jev) and ADR 0146 (workspace endpoints).

## Context

A workspace may buy model access through Vercel AI Gateway and already have its upstream keys configured there. Its public catalog gives prices and model limits. One workspace endpoint (ADR 0146) speaks one protocol and has different capabilities for model discovery, costing and structured outputs. Gateway-specific routing and metered reporting also need a deliberate wire contract.

## Accepted decisions

### 1. Provider and catalog

`vercel` is a dedicated provider. Its model ids are `vercel:<creator>/<model>` so they remain distinct from the makers' ids, OpenRouter's ids and workspace endpoints. Its keys use the usual workspace credential, including per-provider default selection, encryption, rotation and an agent's credential override (ADR 0007). The key-check path makes a small request and keeps the provider's refusal words for an invalid key, exhausted credit or insufficient permission. A list or inference outage leaves a key unchecked. There is no installation environment key.

The catalog comes from the public `GET /v1/models` and is cached in memory like OpenRouter's. The server reads it on use or while an active key exists, with one in-flight load, an hourly refresh, and a minute before retrying a failed refresh. The key-setup check may also load it. Only priced language models with tools and a context window of at least 32,000 tokens enter the language catalog, up to 2,000. The list gives the context and output cap, image and structured-output capability, default prices and any context-size tiers. Where a model lists several context tiers, use the largest rate of each kind above the earliest threshold, and the input rate where the catalog omits a cache price. When a standard rate varies by time of day, use the peak rate, which the budget can reserve. Requests use the standard, global service tier. Prices for opt-in fast, regional and other service tiers do not apply. An unavailable list is an outage. A model removed from an available list gets the existing unlisted-model error.

### 2. Inference

Claude uses the Anthropic SDK with Bearer authentication and native Messages blocks, images, prompt-cache breakpoints and JSON Schema. Other language models use the existing Chat Completions adapter, asking for streamed usage and sending pictures as `image_url` parts when supported. Tool results precede the user message carrying their pictures so the tool-call sequence stays valid. Both protocols send a reasoning effort only when the catalog lists a recognized effort and the request has no model fallback. Claude uses the native effort configuration. Models with toggle-only or absent effort information use the provider defaults. Decision models never enter this adapter and section 5 continues to omit their reasoning effort.

Vercel's [model fallback contract](https://vercel.com/docs/ai-gateway/models-and-providers/model-fallbacks) covers both protocols. Responses is a possible follow-up if models need its opaque reasoning items. The wire uses the default global host.

### 3. Routing and usage

The admin can send `gateway` when adding a key or replace the policy with `PUT /api/app/organizations/{orgId}/credentials/{credentialId}/gateway`. It is stored on the credential as `options.gateway` and returned in its summary. `gateway.models` maps each unprefixed model id to an optional `only` provider list and ordered `fallbacks` list. The default allowlist is the primary model's maker, and the default fallback list is empty. An explicit allowlist applies to the whole chain, so a cross-maker fallback ordinarily needs both makers listed. Each configured fallback must be listed and support the primary's image and structured-output capabilities. A fallback that later loses those capabilities or is delisted is skipped. `zeroDataRetention` is off by default and, when enabled, is sent per request. See [Vercel's provider options](https://vercel.com/docs/ai-gateway/models-and-providers/provider-options).

Outbound requests use protocol headers only. The routing builder takes only the fields above. Custom Reporting (including `ai-reporting-*`, reporting `x-vercel-*`, `user` and `tags`) creates metered writes even on BYOK and can exhaust a budget. It has no setting. Tests inspect the HTTP request received by a fake catalog, Chat Completions and Messages gateway, including a request with routing and credentials. Decisions must follow the same rule when added.

The usage record keeps the requested model and the catalog id that served the call, from routing metadata when available or the model in the response. When Vercel supplies them, the final provider, reported cost, market cost and BYOK flag are recorded separately. The answering model's listed rates determine local spend, including on a BYOK call reported as free. An agent's reservation uses the highest estimated cost of the primary and eligible fallbacks. The report fields are optional because their placement on live streams still needs confirmation.

“Fallback to Vercel Keys” is a Vercel dashboard setting. Workspace administrators manage it there. Creating separate Vercel keys per person through Vercel's API is deferred.

## Follow-ups

- **1b and 1c:** Improve system-task discovery and model context and image capabilities for workspace-defined endpoints separately. See issues #1766, #1675 and #2154 and pull requests #2079 and #1897.
- **1d:** Add decisions through a separate Jev preset, first through the TypeSafe-compatible `/typesafe/v1/systemone` surface. Reuse the ordinary workspace key resolution when importing a key, while retaining the installation's decision settings. Configure the decision model and allowlist separately. Evaluation ids come from the decision list and can use only native decision fallbacks for calibrated judgments. Detect language-model fallback sentinels before interpreting confidence. A later decision can select the OpenAI-compatible Decisions API if needed for vision. The evaluation catalog has advertised reasoning values for `openai/gpt-6-luna-decisions` that the inference API refused, so send no reasoning parameter.
- **2a:** Expose the credential and policy in web and mobile settings. Use the language catalog in the picker and the model endpoints list to warn when an allowed provider also serves another maker's model. Show the answering model and provider where call usage is visible.
- **2b:** Define `auto_models.vercel`, tier defaults and the router and summary picks. Use the language catalog and workspace provider defaults for Automático, routing, reflection, titles and summaries.
- **2c:** Add the gateway option to the decision settings once its backend preset lands.

Before rollout with a real key, confirm where the compatibility streams report routing and cost, how the Messages surface handles mixed cache TTLs, and that the gateway's request log records zero reporting writes.
