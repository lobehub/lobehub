# Maintaining a Provider

Use this for changes to a provider that already exists. [SKILL.md](../SKILL.md) says where a rule belongs; [Focused Regression Lessons](integration-map.md#focused-regression-lessons) lists traps that also apply here.

## Find every provider the change affects

One model family is usually served by several providers, and one runtime can serve several provider IDs. Before editing:

- Search the model bank for the model ID and its variants. Aggregators, cloud hosts and coding plans have their own cards.
- Search for imports of the runtime or helper you change. `superGrok` shares the `xai` payload handlers, `minimaxCodingPlan` shares those of `minimax`, `vertexai` builds on `google`, and `bedrock` and `githubCopilot` use Anthropic helpers.
- Do not assume that a coding plan behaves like its main provider. It can have another endpoint, model list and parameter format, as `volcengineCodingPlan` does.
- State in the PR which related providers you changed, and which you checked and left alone.

## Models

**Add a model**

- Copy facts from the vendor's model page, not from a sibling card: exact ID, context and output limits, abilities, price with currency and unit, cached input price, release date.
- Declare effort once, as `settings.reasoningEffort` (`levels`, optional `default`, optional `controlsThinking`). Set `default` only when the vendor documents it. Do not add another per-model effort parameter.
- Set `isOfficial` only on the card of the vendor that makes the model, and only with a list price. At most one card per model ID and type may have it.
- Check whether the family's `modelId.ts` helpers recognize the new ID. A new version often needs different thinking or sampling parameters.
- When the card adds a description, update `locales/en-US/models.json` and `locales/zh-CN/models.json`.

**Retire a model**

- Read the vendor's deprecation notice for the date and the official replacement, and link it in the PR.
- Use `legacy: true` while the model still works. Remove or replace the card once the upstream stops serving it.
- Search for other uses of the ID: the provider's `checkModel`, default models, aliases, other providers' cards, tests and docs. A retired `checkModel` makes a valid key look broken.
- Keep at least one working built-in model for each type the provider offers. Users with their own key see only what the catalog lists.

**Correct a price or a limit**

Prices feed usage and billing. Check the unit, the currency, tiers and cache rates, and check cards that mirror the same model. Do not present a promotion or a subscription entitlement as the list price.

## Requests

**API mode.** Chat and `generateObject` choose the API separately, so check both. Decide in the runtime from declared data. The runtime treats a set `apiMode` as an explicit choice, so leave it unset when nobody made one and the provider picks the API per model. For most other providers the browser still sends `chatCompletion` while the switch is untouched and a server run sends nothing; test both.

**Parameters.** Send only what the endpoint documents. When the upstream rejects a value, drop it or map it to a documented equivalent in the provider's runtime. Values can also arrive from the public API routes, so do not rely on the UI to limit them.

**Reasoning.** Check three things separately: turning it on and off, the effort sent, and whether earlier reasoning has to return on the next tool-call turn. If it does, test a full round trip: parse the stream, store the reasoning, and compare the second request.

**Streaming and tools.** Do not disable streaming to work around malformed chunks; fix the parser. When you find an old workaround, check whether the models that needed it are still served. Test parallel tool calls and the follow-up request that carries the tool results.

**Prompt cache.** Changing the order or content of the system prompt, tools or earlier messages invalidates the cached prefix and raises cost. Compare two consecutive requests when a change touches them.

**Messages and media.** Keep every system message, not only the first. The upstream may be unable to download our image URLs; the factory already retries once with inline images, so do not add another retry in a provider.

## Errors

1. Take the original upstream message, status and provider from logs or a report. Do not write a pattern from memory.
2. Decide whose problem it is. If our request caused it (an unsupported schema keyword, a rejected parameter), fix the request and leave the error generic. A label that blames the user hides our bug.
3. Otherwise add the wording to `providerWordings.ts` or `patterns.ts` under an existing code. The first match wins, so check the order. Scope it to the provider when the text could match elsewhere.
4. Add a new code only when the user has to do something different. It then needs a type in `packages/types/src/agentRuntime.ts`, a spec in `specs.ts` and copy in `packages/locales/src/default/modelRuntime.ts`, `en-US` and `zh-CN`.
5. Check whether the code is retried. A retry that sends the same rejected request wastes time and can cost money.
6. Test the original message in `packages/model-runtime/src/errors/match.test.ts`.

## Validate

- Run the provider's tests and the tests of every runtime that shares the changed code. After a change to the factory, a protocol or the error registry, run the full `packages/model-runtime` suite.
- After a change to cards, run the `packages/model-bank` tests.
- When what is sent changes, also run the `src/services/chat` and server transport tests. Run server tests from the repository root.
- Each runtime has debug switches named in its `debug` option, such as `DEBUG_VOLCENGINE_RESPONSES=1`. Use them to see what the upstream really returned during a live check.
- A fix that stops an error in chat needs a before and after run in the product. Follow the acceptance section of `AGENTS.md`. If no key is available, name the path that was not verified.
