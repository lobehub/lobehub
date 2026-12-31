/**
 * Runtime context handed to a builtin tool's manifest resolver so the tool can
 * self-trim per conversation context instead of relying on scattered, hard-coded
 * filters in the consuming layers (agentConfigResolver / toolSetComposer).
 *
 * Mirror of the builtin-agent `runtime: (ctx) => config` pattern, but for tools.
 * Extend this with new signals (e.g. isDesktop, isPageEditorReady, groupId) as
 * more tools migrate their context-based trimming here.
 */
export interface BuiltinToolResolveContext {
  /**
   * IM platform the run originates from (bot conversations only). Lets platform-
   * aware tools trim APIs the platform can't fulfil — e.g. the `lobe-message`
   * tool drops `readMessages` on WeChat, which has no history-read API and would
   * otherwise throw `PlatformUnsupportedError` after the model dutifully calls it.
   */
  botPlatform?: {
    /** Platform id (e.g. `wechat`, `discord`). */
    id: string;
    /**
     * `lobe-message` API names this platform does not support. Sourced from the
     * platform definition (`PlatformDefinition.unsupportedMessageApis`) so the
     * manifest trim stays in lock-step with the runtime that throws.
     */
    unsupportedMessageApis?: string[];
  };
  /**
   * A Task run, which is in no Channel of its own: a tool for Channels keeps only its reads, which
   * name the Channel (`TASK_CHANNEL_READ_APIS`).
   */
  channelReadOnly?: boolean;
  /**
   * Where this run executes, derived from the resolved `ExecutionPlan`. The
   * routed desktop-local target stays `local`; other plans mirror their `kind`
   * (`device` / `device-unrouted` / `sandbox` / `none`). Lets exec-capable tools (e.g. builtin-skills)
   * rewrite their API descriptions per environment — most notably
   * `device-unrouted`, where the user picked their local device but it is
   * offline and commands silently fall back to the cloud sandbox. Kept as a
   * plain union to avoid coupling the tool layer to the execution-plan types.
   */
  executionEnv?: 'device' | 'device-unrouted' | 'local' | 'none' | 'sandbox';
  /**
   * Why a `device-unrouted` plan failed to route, mirroring
   * `ExecutionPlanUnroutedReason` (`src/helpers/executionTarget.ts`). Only set
   * when `executionEnv` is `device-unrouted`. Offline reasons and
   * still-selectable reasons (unbound / several devices online, where the
   * remote-device picker is active) need different prompt wording.
   */
  executionEnvUnroutedReason?:
    'ambiguous-online-devices' | 'bound-device-offline' | 'no-bound-device' | 'no-online-device';
  /**
   * True when running inside a sub-agent execution. A nested sub-agent must not
   * be able to dispatch further sub-agents.
   */
  isSubAgent?: boolean;
  /**
   * The run gets one tool for documents and knowledge bases (see `areLibraryToolsMerged` in
   * `@lobechat/mecha`): the documents tool covers both and the knowledge-base tool leaves the pool.
   */
  libraryToolsMerged?: boolean;
  /**
   * The run has no device and its browser (`builtin-browser`) is the one of the conversation's
   * sandbox. Lets a tool that only makes sense next to that browser leave every other run.
   */
  sandboxBrowser?: boolean;
  /**
   * Conversation scope, e.g. 'main' | 'page' | 'task' | 'group' | 'group_agent'
   * | 'thread' | 'sub_agent'. Kept as a string to avoid coupling the tool layer
   * to the operation/message scope unions.
   */
  scope?: string;
}

/**
 * The context in which every resolver lists all of its APIs. Some APIs exist only in some runs and
 * are missing from the tool's static manifest; code that asks about a call without knowing its run
 * looks them up with this.
 */
export const EVERY_API_RESOLVE_CONTEXT: BuiltinToolResolveContext = {
  executionEnv: 'sandbox',
  libraryToolsMerged: true,
  sandboxBrowser: true,
};
