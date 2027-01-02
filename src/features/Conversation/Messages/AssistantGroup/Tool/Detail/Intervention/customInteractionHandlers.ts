import { ClaudeCodeIdentifier } from '@lobechat/builtin-tool-claude-code';
import { CredsApiName, CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { LobeAgentApiName, LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import {
  UserInteractionApiName,
  UserInteractionIdentifier,
} from '@lobechat/builtin-tool-user-interaction';
import { isDeclaredFormIntervention } from '@lobechat/builtin-tools/interventionPresentation';
import { normalizeBuiltinToolIdentifier } from '@lobechat/types';

const COPILOT_IDENTIFIER = 'copilot';
const CURSOR_IDENTIFIER = 'cursor';
const DEVIN_IDENTIFIER = 'devin';
const DROID_IDENTIFIER = 'droid';
const OPENCODE_IDENTIFIER = 'opencode';
const QODER_IDENTIFIER = 'qoder';

interface SubmitToolInteractionOptions {
  createUserMessage?: boolean;
  pluginState?: Record<string, unknown>;
  toolResultContent?: string;
}

interface CustomInteractionSubmitResult {
  options?: SubmitToolInteractionOptions;
  payload: Record<string, unknown>;
}

type CustomInteractionSubmitHandler = (
  payload: Record<string, unknown>,
) => Promise<CustomInteractionSubmitResult | undefined>;

const isLobeAgentAskUserQuestion = (identifier: string, apiName?: string) =>
  identifier === LobeAgentIdentifier && apiName === LobeAgentApiName.askUserQuestion;

const isUserInteractionTool = (identifier: string) =>
  normalizeBuiltinToolIdentifier(identifier) === UserInteractionIdentifier;

const isAskUserQuestionCall = (identifier: string, apiName?: string) =>
  (isUserInteractionTool(identifier) && apiName === UserInteractionApiName.askUserQuestion) ||
  isLobeAgentAskUserQuestion(identifier, apiName);

const customInteractionSubmitHandlers: Array<{
  handler: CustomInteractionSubmitHandler;
  match: (identifier: string, apiName?: string) => boolean;
}> = [
  {
    // `createUserMessage: false` — the completed tool card already renders the
    // answers from `pluginState.askUserAnswers`, so the client runtime must
    // resume from the tool result instead of synthesizing a `role: 'user'`
    // message (which duplicated the answer as a user bubble). This also aligns
    // with the Gateway resume path, which never creates a user turn here.
    handler: async (payload) => ({
      options: { createUserMessage: false, pluginState: { askUserAnswers: payload } },
      payload,
    }),
    match: isAskUserQuestionCall,
  },
];

const findCustomInteractionSubmitHandler = (identifier: string, apiName?: string) =>
  customInteractionSubmitHandlers.find((entry) => entry.match(identifier, apiName))?.handler;

/**
 * Identifiers whose intervention component renders inline as a form (with
 * `onInteractionAction` callbacks) rather than the default approve / reject
 * approval UI. Hetero CLIs (CC AskUserQuestion etc.) need this surface
 * because the answer ships back through IPC, not through a synthetic user
 * turn.
 */
const HETERO_CUSTOM_INTERACTION_IDENTIFIERS = new Set<string>([
  'antigravity',
  ClaudeCodeIdentifier,
  'codex',
  COPILOT_IDENTIFIER,
  CURSOR_IDENTIFIER,
  DEVIN_IDENTIFIER,
  DROID_IDENTIFIER,
  OPENCODE_IDENTIFIER,
  QODER_IDENTIFIER,
]);

export const isHeteroInteractionIdentifier = (identifier: string) =>
  HETERO_CUSTOM_INTERACTION_IDENTIFIERS.has(identifier);

/**
 * Custom forms whose submit is an ordinary tool approval: the card performs
 * its side effect itself (e.g. writing a secret to the credential store) and
 * then lets the tool run, so the run never carries the form's input. The host
 * drops the submit payload and approves; skip becomes reject-and-continue.
 */
export const isApprovalBackedInteraction = (identifier: string, apiName?: string) =>
  (normalizeBuiltinToolIdentifier(identifier) === CredsIdentifier &&
    apiName === CredsApiName.requestCredsInput) ||
  isDeclaredFormIntervention(identifier, apiName);

type InteractionAction =
  | { payload: Record<string, unknown>; type: 'submit' }
  | { payload?: Record<string, unknown>; reason?: string; type: 'skip' }
  | { payload?: Record<string, unknown>; type: 'cancel' };

/**
 * Maps an approval-backed form's action to the tool decision. The result has
 * no room for the payload, so nothing the form submits can reach the run.
 */
export const toApprovalDecision = (
  action: InteractionAction,
): { type: 'approve' } | { reason?: string; type: 'reject' } =>
  action.type === 'submit'
    ? { type: 'approve' }
    : { reason: action.type === 'skip' ? action.reason : undefined, type: 'reject' };

/**
 * lobe-agent reuses the user-interaction `askUserQuestion` card. Unlike the
 * standalone tool (whose whole identifier is a custom interaction), lobe-agent
 * has other APIs (createPlan / clearTodos …) that must keep the default
 * approve/reject UI — so only its `askUserQuestion` API is a custom interaction.
 */
export const isCustomInteractionIdentifier = (identifier: string, apiName?: string) =>
  isUserInteractionTool(identifier) ||
  isLobeAgentAskUserQuestion(identifier, apiName) ||
  isHeteroInteractionIdentifier(identifier) ||
  isApprovalBackedInteraction(identifier, apiName) ||
  Boolean(findCustomInteractionSubmitHandler(identifier, apiName));

export const prepareCustomInteractionSubmit = async (
  identifier: string,
  payload: Record<string, unknown>,
  apiName?: string,
): Promise<CustomInteractionSubmitResult> => {
  const handler = findCustomInteractionSubmitHandler(identifier, apiName);
  const result = await handler?.(payload);

  return result ?? { payload };
};
