# 0046: Text generators for small calls, and prices for other models

Status: accepted on 10 November 2026 (D24). Builds on ADR 0034 (experimental integrations) and ADR 0039 (automatic model choice).

## Decision

1. **One generator for every chat completions endpoint.** `@strukt/provider-openai-compatible` has one `SmallModelProvider` that speaks the chat completions protocol over plain `fetch`, with no client library. Five flavors only set where it lives and whether it needs a key: OpenAI, OpenRouter, Ollama, LM Studio and an address you give (Other endpoint). Each is an experimental integration with its own switch, so one that is off is never built or called.
2. **Models come from the endpoint.** Settings lists what `GET /models` answers, never a list in the code. A release check on an account uses the model you name, so nothing is spent on one you didn't pick.
3. **Keys.** A generator's key is saved to the Keychain as `generator.<id>.apiKey` and sent only in the `Authorization` header. An endpoint on this Mac (`127.0.0.1`, `localhost`, `::1`) needs none, works offline and costs nothing. Plain `http` is refused anywhere else, so a key never crosses the network unencrypted. The `strukt` command never takes a secret as an option: a procedure names its secret field (`meta.secret`), the CLI asks for it without echo (`--ask-key`) and the terminal dashboard leaves it out.
4. **Structured answers.** A request with a schema sends `response_format` with a JSON schema. An endpoint that refuses it (400 or 422) is asked in words from then on for that model, and the answer is parsed and checked with zod against the schema's top level.
5. **Choosing one** (`ai.smallCalls`, Settings › AI › Small calls). Empty follows the default agent (ADR 0034). A generator you choose takes small calls while its switch is on. Choosing one that bills an account asks first. Address and model are kept in `ai.generators`.
6. **Falling back.** A generator call that fails (not one that was stopped or cut by sleep) goes to Claude's small model while it is registered. Activity shows both calls: the failed one and one named "…, after Ollama failed". When Claude also fails, you see the generator's error, since that is what you chose and can fix.
7. **Prices.** Costs for models other than Claude come from LiteLLM's public price list, `model_prices_and_context_window.json` in BerriAI/litellm, MIT licence (Copyright (c) 2023 Berri AI; the licence covers everything outside the repo's `enterprise/` folder, and the list is outside it, checked on 10 November 2026). The engine reads it only while a text generator is on, once a day with `If-None-Match`, never offline or in low-bandwidth mode, and keeps only the text models' prices per million tokens in `cache/prices.json`. Five small OpenAI models' prices from the same list are bundled for the first run and for when the list can't be read. A model the table doesn't know has no price: its tokens count and Usage shows Unknown price. A model on this Mac is free. Every cost from the table is an estimate.
8. **Release checks.** Each generator has one: list models, one word, one short JSON answer. Ollama and LM Studio run with no account, cost nothing and run in read-only runs too. They say Not checked when the app isn't running.

## Why

- Small calls are the lowest-risk place to try other models: short, easy to check, and Claude is there when one fails.
- One protocol covers hosted services and the apps that run models on a Mac, so one implementation and one contract suite serve all five.
- Fetching the price list keeps prices current without a release, and the owner chose it on 9 November 2026. Reading it only while a generator is on means nothing reaches GitHub for people who never turn one on.

## Not decided here

- The Anthropic API as a text generator with its own key (D24.2) waits until a key is lent. It needs only a flavor that speaks the Messages API.
- OpenRouter's own per-model prices from its API, for models the list names only under their maker.
