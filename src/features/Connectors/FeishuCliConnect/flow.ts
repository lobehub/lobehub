import { type FeishuCliConnectionState, getCliConnectorById } from '@lobechat/const';

/**
 * Connecting Feishu is two device flows in a row, each a QR code the user
 * scans with the Feishu app: `app` creates the LobeHub app in their tenant,
 * `user` authorizes that app to act as them.
 */
export type FeishuCliStep = 'app' | 'user';

/**
 * A connector row that a CLI connector flow created (Feishu): no MCP endpoint
 * and no MCP OAuth, so it reconnects through that flow instead.
 */
export const isCliConnectorRow = (connector: { identifier: string; sourceType?: string | null }) =>
  connector.sourceType === 'builtin' && !!getCliConnectorById(connector.identifier);

export type FeishuCliBrand = 'feishu' | 'lark';

export type FeishuCliPollResult =
  | { brand?: FeishuCliBrand; slowDown?: boolean; status: 'pending' }
  | { brand?: FeishuCliBrand; connectorId: string; status: 'success' }
  | { message?: string; status: 'denied' | 'error' | 'expired' };

export interface FeishuCliFlowState {
  /** Bumped for every new QR code, so each attempt gets its own session. */
  attempt: number;
  /** Lark tenants answer from another domain; later app polls must use it. */
  brand: FeishuCliBrand;
  done: boolean;
  /** `slow_down` answers so far in this attempt (RFC 8628 §3.5). */
  slowDowns: number;
  step: FeishuCliStep;
}

export type FeishuCliFlowAction =
  | { result: FeishuCliPollResult; step: FeishuCliStep; type: 'polled' }
  | { type: 'regenerate' }
  | { type: 'startOver' };

/**
 * Where a connect starts: an app that already exists (created but never
 * authorized, or its grant expired) only needs authorizing again.
 */
export const getInitialFeishuCliStep = (state: FeishuCliConnectionState): FeishuCliStep =>
  state === 'pending' || state === 'expired' ? 'user' : 'app';

export const createFeishuCliFlowState = (step: FeishuCliStep): FeishuCliFlowState => ({
  attempt: 0,
  brand: 'feishu',
  done: false,
  slowDowns: 0,
  step,
});

const nextAttempt = (state: FeishuCliFlowState, step: FeishuCliStep): FeishuCliFlowState => ({
  ...state,
  attempt: state.attempt + 1,
  brand: step === 'app' ? 'feishu' : state.brand,
  slowDowns: 0,
  step,
});

export const feishuCliFlowReducer = (
  state: FeishuCliFlowState,
  action: FeishuCliFlowAction,
): FeishuCliFlowState => {
  switch (action.type) {
    case 'regenerate': {
      return nextAttempt(state, state.step);
    }
    case 'startOver': {
      return nextAttempt(state, 'app');
    }
    case 'polled': {
      // A late answer for a step already left behind changes nothing.
      if (state.done || action.step !== state.step) return state;
      const { result } = action;
      if (result.status === 'pending') {
        const brand = result.brand ?? state.brand;
        if (brand === state.brand && !result.slowDown) return state;
        return { ...state, brand, slowDowns: state.slowDowns + (result.slowDown ? 1 : 0) };
      }
      if (result.status !== 'success') return state;
      if (state.step === 'app')
        return nextAttempt({ ...state, brand: result.brand ?? state.brand }, 'user');
      return { ...state, done: true };
    }
  }
};

export type FeishuCliFailure = 'denied' | 'error' | 'expired';

/** What went wrong with the current QR code, if anything; each case offers a new one. */
export const getFeishuCliFailure = ({
  beginFailed,
  poll,
  pollFailed,
}: {
  beginFailed: boolean;
  poll?: FeishuCliPollResult;
  pollFailed: boolean;
}): FeishuCliFailure | undefined => {
  if (beginFailed || pollFailed) return 'error';
  if (poll?.status === 'denied' || poll?.status === 'expired' || poll?.status === 'error')
    return poll.status;
};
