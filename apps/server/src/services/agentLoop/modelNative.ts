import type {
  ChatMethodOptions,
  ChatStreamPayload,
  ModelRuntimeDiagnostics,
  OnFinishData,
} from '@lobechat/model-runtime';
import { isRecord } from '@lobechat/utils/object';

type Validation = NonNullable<ChatMethodOptions['beforeProviderRequest']>;
type Mode = Parameters<Validation>[0];
type Issue =
  | 'provider_action_unverified'
  | 'provider_stream_unconfirmed'
  | 'provider_state_disabled'
  | 'native_tools_disabled'
  | 'provider_retry_blocked';

function localTools(mode: Mode, tools: unknown, allowed: Set<string>) {
  if (tools === undefined || tools === null) return true;
  return (
    Array.isArray(tools) &&
    tools.every((tool) => {
      if (!isRecord(tool)) return false;
      if (mode === 'messages') {
        return (
          (tool.type === undefined || tool.type === 'custom') &&
          typeof tool.name === 'string' &&
          allowed.has(tool.name)
        );
      }
      const def = mode === 'responses' ? tool : tool.function;
      return (
        tool.type === 'function' &&
        isRecord(def) &&
        typeof def.name === 'string' &&
        allowed.has(def.name)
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
  constructor(payload: ChatStreamPayload) {
    this.#allowed = new Set(payload.tools?.map(({ function: fn }) => fn.name));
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
    if (
      body.mcp_servers != null ||
      body.web_search_options != null ||
      body.container != null ||
      !localTools(mode, body.tools, this.#allowed)
    )
      this.#reject('native_tools_disabled');
    if (mode === 'responses' && Array.isArray(body.input)) {
      for (const item of body.input) {
        if (!isRecord(item)) continue;
        if (item.type === 'item_reference') this.#reject('provider_state_disabled');
        if (item.type === 'additional_tools' && !localTools(mode, item.tools, this.#allowed))
          this.#reject('native_tools_disabled');
      }
    }
    this.#mode = mode;
  };
  #reject(issue: Issue): never {
    this.#issue ??= issue;
    throw new Error('Unnegotiated provider operation');
  }

  providerAction = () => {
    this.#issue = 'provider_action_unverified';
  };

  observe(diagnostics: ModelRuntimeDiagnostics, calls?: OnFinishData['toolsCalling']) {
    const response = diagnostics.providerResponse;
    if (
      response?.eventCounts?.['content_block_start:server_tool_use'] ||
      calls?.some(
        (call) =>
          call.type !== 'function' || !!call.namespace || !this.#allowed.has(call.function.name),
      )
    )
      this.providerAction();
    if (
      response?.apiMode === 'responses' &&
      response.eventCount > 0 &&
      (!response.terminalEventReceived || (calls?.length && response.stopReason !== 'completed'))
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
      issue: this.#issue,
      ...(this.#mode === 'responses' && { responseHandle: false, store: false }),
    };
  }
}
