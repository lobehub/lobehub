import type {
  ChatMethodOptions,
  ChatStreamPayload,
  ModelRuntimeDiagnostics,
  OnFinishData,
} from '@lobechat/model-runtime';
import { isRecord } from '@lobechat/utils/object';

import type { ToolCall } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { AnchorMode, ToolChanges } from './modelToolChanges';

type Validation = NonNullable<ChatMethodOptions['beforeProviderRequest']>;
type Mode = Parameters<Validation>[0];
type Issue =
  | 'provider_action_unverified'
  | 'provider_stream_unconfirmed'
  | 'provider_state_disabled'
  | 'native_tools_disabled'
  | 'provider_retry_blocked';

const searchName = /^\$?(?:web|x)_search(?:_\w+)?$/;

/** The provider runs its own search inside one request. The host turns it on
 * with `enabledSearch`, and the provider adapter then declares it. */
function searchTool(tool: Record<string, unknown>) {
  if (tool.type === 'builtin_function')
    return isRecord(tool.function) && searchName.test(String(tool.function.name));
  return typeof tool.type === 'string' && searchName.test(tool.type);
}

function localTools(mode: Mode, tools: unknown, allowed: Set<string>, search = false) {
  if (tools === undefined || tools === null) return true;
  return (
    Array.isArray(tools) &&
    tools.every((tool) => {
      if (!isRecord(tool)) return false;
      if (search && searchTool(tool)) return true;
      if (mode === 'messages') {
        return (
          (tool.type === undefined || tool.type === 'custom') &&
          typeof tool.name === 'string' &&
          allowed.delete(tool.name)
        );
      }
      const def = mode === 'responses' ? tool : tool.function;
      return (
        tool.type === 'function' &&
        isRecord(def) &&
        typeof def.name === 'string' &&
        allowed.delete(def.name)
      );
    })
  );
}

/** Loop v1 has no provider storage grant or provider-job reconciliation API.
 * Validate the SDK's final input after route transforms. A server tool may
 * already have run, so an ambiguous response cannot yield local proposals. */
export class NativePolicy {
  #mode?: Mode;
  #issue?: Issue;
  #allowed: Set<string>;
  #changes?: ToolChanges;
  #actual?: AnchorMode;
  #search: boolean;
  #searchModel: boolean;
  constructor(payload: ChatStreamPayload, changes?: ToolChanges) {
    this.#search = payload.enabledSearch === true;
    // These models always search. Their adapter sends the options every time.
    this.#searchModel = !!payload.model?.includes('-search-');
    this.#allowed = new Set(payload.tools?.map(({ function: fn }) => fn.name));
    this.#changes = changes;
  }

  validate: Validation = (mode, body) => {
    if (this.#mode || this.#issue) this.#reject('provider_retry_blocked');
    if (
      !isRecord(body) ||
      body.previous_response_id != null ||
      body.conversation != null ||
      body.background === true ||
      body.store === true ||
      (mode === 'responses' && body.store !== false)
    )
      this.#reject('provider_state_disabled');
    const remaining = new Set(this.#allowed);
    if (
      body.mcp_servers != null ||
      (body.web_search_options != null && !this.#search && !this.#searchModel) ||
      body.container != null ||
      !localTools(mode, body.tools, remaining, this.#search)
    )
      this.#reject('native_tools_disabled');
    if (mode === 'responses' && Array.isArray(body.input)) {
      let pending: string | undefined;
      for (const item of body.input) {
        if (!isRecord(item)) continue;
        if (item.type === 'item_reference') this.#reject('provider_state_disabled');
        if (pending && item.type !== 'tool_search_output') this.#reject('native_tools_disabled');
        if (item.type === 'additional_tools') {
          if (item.role !== 'developer') this.#reject('native_tools_disabled');
          this.#check('additional_tools', mode, item.tools, remaining);
        }
        if (item.type === 'tool_search_call') {
          if (
            !this.#changes?.expected ||
            item.execution !== 'client' ||
            typeof item.call_id !== 'string' ||
            !item.call_id ||
            item.status !== 'completed'
          )
            this.#reject('native_tools_disabled');
          pending = item.call_id;
        }
        if (item.type === 'tool_search_output') {
          if (
            !pending ||
            item.call_id !== pending ||
            item.execution !== 'client' ||
            item.status !== 'completed'
          )
            this.#reject('native_tools_disabled');
          this.#check('tool_search', mode, item.tools, remaining);
          pending = undefined;
        }
      }
      if (pending) this.#reject('native_tools_disabled');
    }
    if (mode === 'messages' && Array.isArray(body.messages)) {
      for (const item of body.messages) {
        if (!isRecord(item) || !Array.isArray(item.content)) continue;
        for (const block of item.content) {
          if (!isRecord(block) || block.type !== 'tool_addition') continue;
          if (
            item.role !== 'system' ||
            !isRecord(block.tool) ||
            block.tool.type !== 'tool_definition'
          )
            this.#reject('native_tools_disabled');
          this.#check('tool_addition', mode, [block.tool.definition], remaining);
        }
      }
    }
    if (
      !this.#actual &&
      Array.isArray(body.messages) &&
      this.#changes?.verifyResultDeclarations(body.messages, remaining)
    )
      this.#actual = 'tool_result';
    // Never let a fallback silently discard a selected definition.
    if (remaining.size && this.#changes) this.#reject('native_tools_disabled');
    this.#mode = mode;
  };
  #check(kind: AnchorMode, mode: Mode, tools: unknown, remaining: Set<string>) {
    if (
      !this.#changes?.expected ||
      !Array.isArray(tools) ||
      !tools.length ||
      !localTools(mode, tools, remaining)
    )
      this.#reject('native_tools_disabled');
    this.#actual = kind;
  }

  baseline(calls: ToolCall[]) {
    return this.#changes?.accepted(calls, this.#actual);
  }

  rejectChanges(text: string) {
    if (
      !this.#mode ||
      !this.#actual ||
      !this.#changes ||
      !/\b(?:unsupported|not (?:allowed|supported)|unknown|unexpected|unrecognized|invalid|does not support|not permitted)\b/i.test(
        text,
      )
    )
      return false;
    const named = {
      additional_tools: /\badditional_tools\b/i,
      tool_addition: /\b(?:tool_addition|inline-tools|tool_definition)\b/i,
      tool_result: /\btools_added\b/i,
      tool_search: /\btool_search(?:_output|_call)?\b/i,
    };
    if (!named[this.#actual].test(text)) return false;
    this.#changes.disable();
    return true;
  }
  #reject(issue: Issue): never {
    this.#issue ??= issue;
    throw new Error('Unnegotiated provider operation');
  }

  /** A stream can report the provider's own search as a tool call. It already
   * ran there, so it is neither a proposal nor evidence of an open call. */
  localCalls(calls: OnFinishData['toolsCalling']) {
    if (!this.#search) return calls;
    return calls?.filter(
      ({ function: { name } }) => this.#allowed.has(name) || !searchName.test(name),
    );
  }

  providerAction = () => {
    // `validate` admits no other provider operation than the search.
    if (this.#search) return;
    this.#issue = 'provider_action_unverified';
  };

  observe(
    diagnostics: ModelRuntimeDiagnostics,
    calls?: OnFinishData['toolsCalling'],
    provisional?: OnFinishData['toolsCalling'],
  ) {
    const response = diagnostics.providerResponse;
    if (
      response?.eventCounts?.['content_block_start:server_tool_use'] ||
      calls?.some(
        (call) =>
          call.type !== 'function' || !!call.namespace || !this.#allowed.has(call.function.name),
      )
    )
      this.providerAction();
    if (provisional?.length) {
      const finalIds = new Set(calls?.map((call) => call.id));
      if (
        provisional.length > finalIds.size ||
        provisional.some((call) => call.id && !finalIds.has(call.id))
      )
        this.#issue ??= 'provider_stream_unconfirmed';
    }
    if (!response?.eventCount) return;
    // A usage chunk or EOF can flush the SDK's event accumulator even when
    // the provider never confirmed its tool calls. A last argument patch
    // can also share a frame with a truncation reason.
    const { apiMode, terminalEventReceived, stopReason } = response;
    if (
      apiMode === 'responses' &&
      (!terminalEventReceived || (calls?.length && stopReason !== 'completed'))
    )
      this.#issue ??= 'provider_stream_unconfirmed';
    if (
      calls?.length &&
      ((apiMode === 'messages' && (!terminalEventReceived || stopReason !== 'tool_use')) ||
        (apiMode === 'chat_completions' &&
          (!terminalEventReceived ||
            !['tool_calls', 'function_call', 'stop'].includes(stopReason ?? ''))))
    )
      this.#issue ??= 'provider_stream_unconfirmed';
  }

  get failure() {
    if (!this.#issue) return;
    const prevented =
      this.#issue === 'provider_state_disabled' || this.#issue === 'native_tools_disabled';
    return {
      disposition: prevented ? 'not_sent' : 'unknown',
      errorClass: this.#issue,
      overflow: undefined,
    };
  }

  get report() {
    return {
      checked: this.#mode,
      ...(this.#changes && { tools: this.#changes.report(this.#actual) }),
      issue: this.#issue,
      ...(this.#mode === 'responses' && { responseHandle: false, store: false }),
    };
  }
}
