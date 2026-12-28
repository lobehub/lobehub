---
name: model-provider
description: 'Use for any change to an AI model provider: adding one, or maintaining an existing one (provider cards, model cards, runtime payloads, API mode, reasoning, tools, error classification, retired models, provider docs).'
argument-hint: '[provider-name]'
---

# Model Providers

Read this before changing `packages/model-bank`, `packages/model-runtime`, or shared code that behaves differently for one provider.

| Task                                                                            | Read                                                                                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Add a provider                                                                  | [Adding a provider](references/adding-provider.md), then the [integration map](references/integration-map.md) |
| Fix or extend an existing provider, add or retire its models, classify an error | [Maintaining a provider](references/maintaining-provider.md)                                                  |
| Local server or desktop application (Ollama, LM Studio, Unsloth…)               | [Local providers](references/local-providers.md)                                                              |
| Setup guides and environment variables                                          | [Provider documentation](references/documentation.md)                                                         |
| `knowledgeCutoff`, `family`, `generation`                                       | [model-bank-metadata](../model-bank-metadata/SKILL.md)                                                        |

Paths are relative to the open-source repository root; in a Cloud checkout, prefix them with `lobehub/`. Hosted model configuration is a separate workflow owned by the deployment operator. Do not copy private deployment settings or routing into this skill or an OSS change.

## Where a rule belongs

Put a rule in the narrowest place that covers every request it applies to.

| The rule is about                                  | It belongs in                                                                          |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| One model: limits, abilities, price, effort levels | Its model card, `packages/model-bank/src/aiModels/`                                    |
| A provider trait that shared code has to act on    | The provider card's `settings`, `packages/model-bank/src/modelProviders/<provider>.ts` |
| One provider's request or response format          | `packages/model-runtime/src/providers/<provider>/`                                     |
| A model family, on every provider that serves it   | The family's `modelId.ts` helper, for example `providers/anthropic/modelId.ts`         |
| Every provider that speaks one protocol            | `packages/model-runtime/src/core/protocols/` or the runtime factory                    |
| How an upstream error is named and explained       | `packages/model-runtime/src/errors/`                                                   |

Chat services, stores, server transports and runtime factories read declared traits. Do not add `provider === ModelProvider.X` branches or provider ID lists there. Some older ones remain: do not copy them, and move one into the card when your change touches it.

### Declaring a provider trait

Check `AiProviderSettings` (`packages/model-bank/src/types/aiProvider.ts`) for an existing field first. Two that affect requests:

- `responsesApiModels`: model ID prefixes that use Responses while the user has not touched the provider's switch. The runtime must also pass it to the factory as `chatCompletion.defaultResponseModels`; the card alone does not change routing. Use the factory's `useResponseModels` instead when an explicit "on" must stay limited to the listed models.
- `acceptDeploymentName`: the adapter reads `payload.deploymentName` next to the logical model ID. Set it only when the adapter consumes the field, otherwise it goes upstream as an unknown parameter.

For a new trait:

1. Add the field to both the type and `AiProviderSettingsSchema`. Name it after the capability, not the provider.
2. Expose a lookup by provider ID from `packages/model-bank/src/modelProviders/index.ts`.
3. Use that one lookup on the browser and server paths, and test which providers declare the trait.

[PR lobehub#26043](https://github.com/lobehub/lobehub/pull/26043) (Volcengine) is the precedent. Its first version spread Volcengine checks over the chat service and the server transport.

## Rules for every change

- Base capabilities, prices, limits and parameters on official sources, and record the URL and access date in the PR. Mark unknowns instead of guessing. Verify the endpoint you integrate, not only the model's announcement.
- A request can start in the browser or on the server, and both must reach the same decision. Compare `src/services/chat` with `apps/server/src/modules/AgentRuntime/adapters/ServerLLMTransport.ts` when changing what is sent.
- Choose behavior from the logical model ID. A deployment name or endpoint ID can hide the model family.
- A user's explicit setting wins over a default. Keep saved choices working when a default changes.
- Change a shared factory, protocol or error handler only for an observed gap, and check the other providers that use it.
- Tests assert the outgoing request or the parsed response, and fail without the fix. Mocks do not prove that the upstream accepts it: report whether a live call was made.
