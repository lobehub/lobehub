import { isRemoteServerNetworkError } from '@lobechat/types';
import { type TRPCClientError, type TRPCLink } from '@trpc/client';
import {
  createTRPCClient,
  httpBatchLink,
  httpBatchStreamLink,
  httpLink,
  httpSubscriptionLink,
  splitLink,
} from '@trpc/client';
import { createTRPCReact } from '@trpc/react-query';
import { observable } from '@trpc/server/observable';
import debug from 'debug';
import { type ModelProvider } from 'model-bank';
import superjson from 'superjson';

import { isDesktop } from '@/const/version';
import { type LambdaRouter } from '@/server/routers/lambda';

import { closeSocket, createSocketFetch, isSocketReady } from './socketFetch';
import {
  detectUnreadableServerResponse,
  findUnreadableServerResponseError,
} from './unreadableServerResponse';

const log = debug('lobe-image:lambda-client');

// 401 error debouncing: prevent showing multiple login notifications in short time
let last401Time = 0;
let lastMarket401Time = 0;
const MIN_401_INTERVAL = 5000; // 5 seconds

const isPublicShareRoute = () =>
  typeof location !== 'undefined' && location.pathname.startsWith('/share/');

// `@trpc/client` throws `TransformResultError` when a response body parses as
// JSON but is not a `TRPCResponse` — the desktop proxy's 5xx network envelope
// (`{ errorType, body }`), a gateway/WAF JSON error page, and so on. Its message
// is an internal transport detail, yet every surface that renders `err.message`
// prints it verbatim: that is how "Unable to transform response from server"
// ends up as the description of the "agent config failed to load" alert above
// the chat input while the app is simply offline. Rewrite it into copy that
// says what actually happened.
const TRANSFORM_RESULT_ERROR_MESSAGE = 'Unable to transform response from server';

//
// A body that is not JSON at all (a gateway HTML error page) is caught earlier,
// in `linkOptions.fetch`, which still holds the response and can keep its
// status and request id for the copy.
const rewriteUnreadableResponseMessage = async (err: TRPCClientError<LambdaRouter>) => {
  const unreadable = findUnreadableServerResponseError(err);
  if (!unreadable && err.message !== TRANSFORM_RESULT_ERROR_MESSAGE) return;

  // dynamic import to avoid circular dependency
  const { unreadableResponseMessage } =
    await import('@/components/Error/unreadableResponseMessage');

  err.message = unreadableResponseMessage(err.meta?.responseJSON, unreadable);
};

// handle error
const errorHandlingLink: TRPCLink<LambdaRouter> = () => {
  return ({ op, next }) =>
    observable((observer) =>
      next(op).subscribe({
        complete: () => observer.complete(),
        error: async (err) => {
          // Check if this is an abort error and should be ignored
          const isAbortError =
            err.message.includes('aborted') ||
            err.name === 'AbortError' ||
            err.cause?.name === 'AbortError' ||
            err.message.includes('signal is aborted without reason');

          if (!isAbortError) await rewriteUnreadableResponseMessage(err);

          const showError = (op.context?.showNotification as boolean) ?? true;
          const status = err.data?.httpStatus as number;

          // Check if this is a market API call
          const isMarketApi = op.path.startsWith('market.');

          // Don't show notifications for abort errors
          if (showError && !isAbortError) {
            switch (status) {
              case 401: {
                if (isMarketApi) {
                  // Market API 401: emit event for MarketAuthProvider to handle
                  // Don't trigger LobeChat logout for market auth issues
                  const { getUserStoreState } = await import('@/store/user/store');
                  // Without a LobeChat session a market.* 401 is not a Market auth
                  // issue — let it bubble instead of triggering the auth modal
                  if (!getUserStoreState().isSignedIn) break;
                  const now = Date.now();
                  if (now - lastMarket401Time > MIN_401_INTERVAL) {
                    lastMarket401Time = now;
                    // Dynamically import to avoid circular dependencies
                    const { marketAuthEvents } =
                      await import('@/layout/AuthProvider/MarketAuth/events');
                    const { pathToMarketAuthScene } =
                      await import('@/layout/AuthProvider/MarketAuth/scenes');
                    marketAuthEvents.emit('market-unauthorized', {
                      path: op.path,
                      scene: pathToMarketAuthScene(op.path),
                      timestamp: now,
                    });
                  }
                } else {
                  // Non-market 401: handle as before (LobeChat session expired)
                  const now = Date.now();
                  if (now - last401Time > MIN_401_INTERVAL) {
                    last401Time = now;
                    // Desktop app doesn't have the web auth routes like `/signin`,
                    // so skip the login redirect/notification there. A public
                    // share page renders without a session, so a 401 from a side
                    // query there must not log the reader out or leave the page.
                    if (!isDesktop && !isPublicShareRoute()) {
                      const { getUserStoreState } = await import('@/store/user/store');
                      const { isSignedIn, logout } = getUserStoreState();
                      // If user is still marked as signed in but got 401,
                      // session is invalid - clear client state first
                      if (isSignedIn) {
                        const params = new URLSearchParams({ callbackUrl: location.toString() });
                        params.set('reason', 'sessionExpired');
                        await logout({ redirectTo: `/signin?${params.toString()}` });
                      } else {
                        // No session to expire: ask to sign in without the
                        // "session expired" notice.
                        const { loginRequired } =
                          await import('@/components/Error/loginRequiredNotification');
                        loginRequired.redirect();
                      }
                    }
                  }
                }
                // Mark error as non-retryable to prevent SWR infinite retry loop
                err.meta = { ...err.meta, shouldRetry: false };
                break;
              }

              default: {
                console.error(err);
              }
            }
          }

          observer.error(err);
        },
        next: (value) => observer.next(value),
      }),
    );
};

// Desktop backend proxy serializes upstream network failures (offline, timeout,
// DNS, refused) as a 5xx JSON ErrorResponse (500; 502 before) — surface those as
// a network-problem toast so users don't read their own connectivity issues as
// app bugs. `X-Proxy-Error` is set only by the desktop proxy's failure paths, so
// a real server-side 5xx (no header) is never mistaken for a local network problem.
const isProxyNetworkFailure = (response: Response) =>
  response.status >= 500 && response.headers.has('X-Proxy-Error');

/**
 * Network error types already toasted during the current outage. While offline,
 * background polls fail every few seconds; re-firing the toast on each one (even
 * under the same id) keeps it pinned bottom-right for the whole outage and
 * brings it back right after the user closes it. That corner holds an in-topic
 * question card's Submit button, so clicks landed on the toast and the answer
 * was silently never sent. Toast once per outage; any response that reaches the
 * server ends the outage.
 */
const notifiedNetworkErrorTypes = new Set<string>();

const notifyRemoteServerNetworkError = async (response: Response) => {
  try {
    const data = (await response.clone().json()) as { errorType?: unknown };
    if (!isRemoteServerNetworkError(data.errorType)) return;
    if (notifiedNetworkErrorTypes.has(data.errorType)) return;
    notifiedNetworkErrorTypes.add(data.errorType);

    const { remoteServerErrorToast } = await import('@/components/Error/remoteServerErrorToast');
    remoteServerErrorToast(data.errorType);
  } catch {
    /* body was not the proxy envelope */
  }
};

// 2. Shared link options
const linkOptions = {
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    // Ensure credentials are included to send cookies (like mp_token)
    const response = await fetch(input, { ...init, credentials: 'include' });
    if (isDesktop) {
      if (isProxyNetworkFailure(response)) void notifyRemoteServerNetworkError(response);
      else notifiedNetworkErrorTypes.clear();
    }

    // Throw while the response is still in hand: past this point @trpc/client
    // calls `res.json()` and, on an HTML error page, drops the response along
    // with its status and the request id we need to trace the failure.
    const unreadable = await detectUnreadableServerResponse(response);
    if (unreadable) throw unreadable;

    return response;
  },
  headers: async () => {
    // dynamic import to avoid circular dependency
    const { createHeaderWithAuth } = await import('@/services/_auth');

    let provider: ModelProvider | undefined;
    // for image page, we need to get the provider from the store
    log('Getting provider from store for image page: %s', location.pathname);
    if (location.pathname === '/image') {
      const { getImageStoreState } = await import('@/store/image');
      const { imageGenerationConfigSelectors } =
        await import('@/store/image/slices/generationConfig/selectors');
      provider = imageGenerationConfigSelectors.provider(getImageStoreState()) as ModelProvider;
      log('Getting provider from store for image page: %s', provider);
    }

    // Only include provider in JWT for image operations
    // For other operations (like knowledge base embedding), let server use its own config
    const headers = await createHeaderWithAuth(provider ? { provider } : undefined);

    // Let business layer contribute extra headers (e.g. workspace context in Cloud).
    // Community ships an empty stub at this slot.
    const { getBusinessTrpcHeaders } = await import('@/business/client/trpc-headers');
    Object.assign(headers as Record<string, string>, await getBusinessTrpcHeaders());

    // Mutation responses carry message lists too; without this they would drop
    // the Work types this client renders and wipe their cards from the store.
    const { workTypeOptInHeaders } = await import('@/services/workTypeOptIn');
    Object.assign(headers as Record<string, string>, workTypeOptInHeaders());

    log('Headers: %O', headers);
    return headers;
  },
  transformer: superjson,
  url: '/trpc/lambda',
};

// Procedures that should skip batching for faster initial load
const initialLoadProcedures = new Set(['user.getUserState', 'config.getGlobalConfig']);
// `message.getMessages` can serialize multi-MB payloads on very long topics and
// run for tens of seconds when the data is cold. Batched with the rest of the
// initial load, one slow read delays the whole batch; if it exceeds the upstream
// request timeout the response comes back as an HTML error page instead of JSON,
// so every sibling procedure in the batch (e.g. `agent.getAgentConfigById`) fails
// its `JSON.parse` with `Unexpected token '<'`. Split it out so a slow message
// read only slows itself.
// `project.detail` joins topic agents and reads members, tasks, works and
// reviews; batched, it held the project's topic list sent beside it and a
// project topic opened on a blank pane until the detail answered.
// `file.listOrphanedFiles` reads every tool call the account ever made to tell
// which files are still shown, which takes minutes on a busy account; the drive
// asks for it beside its list, so batched it kept the drive on its skeleton.
const slowProcedures = new Set([
  'file.listOrphanedFiles',
  'market.getAssistantList',
  'message.getMessages',
  'project.detail',
]);
// Procedures whose latency is felt directly as "the UI is stuck". The gateway
// token refresh gates every reconnect: until it answers, the client cannot
// register the local operation that drives the status tray, the sidebar elapsed
// time and the stop button — so a topic switch shows a live run as idle for as
// long as the slowest procedure sharing its batch. It is a cheap read; give it
// its own request instead of the shared queue.
const latencyCriticalProcedures = new Set([
  'aiAgent.refreshGatewayToken',
  // The rows of the drive, a library and the Docs home: the page is a skeleton
  // until they answer, so no sidebar or badge read may hold them.
  'file.getKnowledgeItems',
  'file.homeItems',
  // The share-visitor mirror of the same reconnect handshake.
  'shareChat.refreshGatewayToken',
  // Decides whether entering a workspace opens its onboarding page. Entering a
  // workspace revalidates every SWR key at once; batched, this read waited for
  // the slowest home read and the admin stayed on the home page.
  'workspace.getSettings',
  // The member's model override on a shared Workspace Agent: the chat input's
  // model and Agent-mode controls hold a placeholder until it answers on a
  // cold load. Batched, that wait grew to the slowest read beside it.
  'workspaceUserSettings.getPreference',
]);
const SKIP_BATCH_PROCEDURES = new Set([
  ...initialLoadProcedures,
  ...slowProcedures,
  ...latencyCriticalProcedures,
]);

// Every `device.*` read leaves the server and hops to one of the user's own
// machines, where the server waits out a 10-60s RPC timeout if that machine is
// asleep, offline or busy. Batched with ordinary lambda reads, one such hop
// holds the whole batch's response — opening a topic with a working directory
// fires several of them at once (git branch / ahead-behind / working tree /
// linked PR / agent quota). Keep them batched among themselves, but in their
// own dataloader so they can only ever delay each other.
const DEVICE_RPC_PREFIX = 'device.';

// Queries whose input can exceed the GET URL budget (`maxURLLength` 2083):
// the transfer-job status poll sends the visible-topic candidate set (up to
// 1000 ids), which httpBatchLink would reject client-side with "Input is too
// big for a single dispatch". Route them over POST instead (the lambda route
// handler enables `allowMethodOverride`).
const LARGE_INPUT_QUERY_PROCEDURES = new Set([
  'agent.getTransferJobStatus',
  'group.getTransferJobStatus',
  // Takes every projected tool row of a topic at once; ~60 ids already exceed
  // the batched GET's 2083-char budget, and a tool-heavy topic is exactly when
  // it is called.
  'message.getToolResultPayloads',
  // Bulk reasoning hydration for export or multi-block fetches can also exceed
  // the batched GET's 2083-char URL budget.
  'message.getReasonings',
  // The sidebar asks for every visible agent group's device binding at once;
  // the supported 100-topic page can hold ~100 distinct agent ids, far past
  // the batched GET's 2083-char budget.
  'device.getAgentDeviceBindings',
  // Takes every document id a topic's history read; a read-heavy topic can pass
  // dozens of ids, and a dropped lookup would let deleted documents back into
  // the model context.
  'agentDocument.listRevokedDocumentReads',
  // "Archive merged PR topics" asks for the linked PRs of every listed topic,
  // 100 ids per read — about 3,000 characters as a GET.
  'work.listTopicsPullRequests',
]);

/**
 * Operation context key for the one-shot LLM relay headers (`withLlmRelay`):
 * the tab subscribed a gateway channel for this call's LLM requests, and the
 * server must see which. Per call, so such a call never shares a batch.
 */
export const LLM_RELAY_HEADERS_CONTEXT_KEY = 'llmRelayHeaders';

const getLlmRelayHeaders = (op: { context: Record<string, unknown> }) =>
  op.context?.[LLM_RELAY_HEADERS_CONTEXT_KEY] as Record<string, string> | undefined;

/** TRPC call options carrying a one-shot relay's headers; none without a relay. */
export const withLlmRelay = (relay?: { headers: Record<string, string> }) =>
  relay ? { context: { [LLM_RELAY_HEADERS_CONTEXT_KEY]: relay.headers } } : undefined;

// 3. splitLink to conditionally disable batching
const buildBatchedHttpLinks = (options: typeof linkOptions) =>
  splitLink({
    condition: (op) => LARGE_INPUT_QUERY_PROCEDURES.has(op.path),
    false: splitLink({
      condition: (op) => SKIP_BATCH_PROCEDURES.has(op.path),
      false: splitLink({
        condition: (op) => op.path.startsWith(DEVICE_RPC_PREFIX),
        // Two distinct link instances on purpose: each `httpBatchLink` owns its
        // own dataloader, which is what keeps the device hops in a separate HTTP
        // request from everything else.
        false: httpBatchLink({ ...options, maxURLLength: 2083 }),
        true: httpBatchLink({ ...options, maxURLLength: 2083 }),
      }),
      true: httpLink(options),
    }),
    true: httpLink({ ...options, methodOverride: 'POST' }),
  });

// Answers with `Set-Cookie`, which only an HTTP response can deliver.
const COOKIE_WRITING_PROCEDURE = 'market.registerM2MToken';

/**
 * Runtime flag `trpc_websocket`: a query leaves over the tab's WebSocket when one is open, so it is
 * answered as soon as it is ready instead of with the slowest read of its batch. Mutations and
 * everything below keep HTTP. Checked per query, because the flag arrives after this module loads.
 */
const shouldUseSocket = (op: { path: string; type: string }) =>
  op.type === 'query' &&
  op.path !== COOKIE_WRITING_PROCEDURE &&
  !LARGE_INPUT_QUERY_PROCEDURES.has(op.path) &&
  isSocketReady();

const cookieWritingFetch: typeof linkOptions.fetch = async (input, init) => {
  const response = await linkOptions.fetch(input, init);
  // The open socket still carries the cookies from before this answer.
  closeSocket();
  return response;
};

const buildSocketOrHttpLinks = (options: typeof linkOptions) =>
  splitLink({
    condition: shouldUseSocket,
    false: splitLink({
      condition: (op) => op.path === COOKIE_WRITING_PROCEDURE,
      false: buildBatchedHttpLinks(options),
      true: httpLink({ ...options, fetch: cookieWritingFetch }),
    }),
    true: httpLink({ ...options, fetch: createSocketFetch(options.fetch) }),
  });

const buildHttpLinks = (options: typeof linkOptions) =>
  splitLink({
    condition: (op) => !!getLlmRelayHeaders(op),
    false: splitLink({
      // Source snapshots can exceed the serverless buffered-response limit.
      condition: (op) => op.path === 'canvas.getProject',
      false: buildSocketOrHttpLinks(options),
      true: httpBatchStreamLink({ ...options, maxItems: 1 }),
    }),
    true: httpLink({
      ...options,
      headers: async ({ op }) => ({
        ...(await options.headers()),
        ...getLlmRelayHeaders(op),
      }),
      methodOverride: 'POST',
    }),
  });

const customSplitLink = splitLink({
  condition: (op) => op.type === 'subscription',
  false: buildHttpLinks(linkOptions),
  // EventSource sends the same-origin session cookie. Subscription event payloads are progress
  // hints only; all durable onboarding state is still read via the authenticated polling calls.
  true: httpSubscriptionLink({ transformer: superjson, url: linkOptions.url }),
});

// 4. assembly links
const links = [errorHandlingLink, customSplitLink];

export const lambdaClient = createTRPCClient<LambdaRouter>({
  links,
});

/**
 * A lambda client pinned to an EXPLICIT workspace scope. The default
 * `lambdaClient` resolves its workspace context from the business headers slot
 * (the currently-active workspace); flows that target a workspace the user is
 * not currently in — e.g. sharing a personal device into a chosen workspace
 * from the personal settings page — pin the workspace header per client
 * instead. The override runs after the business headers merge, so it wins.
 * `null` pins the personal scope: the workspace header is dropped even while a
 * workspace is active.
 */
/** The shared headers with the workspace header pinned to `workspaceId` (`null`: personal). */
const pinWorkspaceHeaders = (workspaceId: string | null) => async () => {
  const headers = (await linkOptions.headers()) as Record<string, string>;
  // Same contract as the cloud business headers slot / the server's
  // `WORKSPACE_ID_HEADER` (src/app/(backend)/webapi/_utils/workspace.ts).
  if (workspaceId) return { ...headers, 'X-Workspace-Id': workspaceId };

  const { 'X-Workspace-Id': _, ...personal } = headers;
  return personal;
};

export const createWorkspaceLambdaClient = (workspaceId: string | null) => {
  const scopedLinkOptions = { ...linkOptions, headers: pinWorkspaceHeaders(workspaceId) };
  return createTRPCClient<LambdaRouter>({
    links: [
      errorHandlingLink,
      splitLink({
        condition: (op) => op.type === 'subscription',
        false: buildHttpLinks(scopedLinkOptions),
        true: httpSubscriptionLink({ transformer: superjson, url: scopedLinkOptions.url }),
      }),
    ],
  });
};

/**
 * The lambda client for an optional scope: `undefined` follows the active workspace like
 * `lambdaClient`; a workspace id or `null` (personal) pins it like
 * {@link createWorkspaceLambdaClient}.
 */
export const scopedLambdaClient = (workspaceId?: string | null) =>
  workspaceId === undefined ? lambdaClient : createWorkspaceLambdaClient(workspaceId);

/**
 * A lambda client whose requests outlive the page: each call is one unbatched
 * `fetch` with `keepalive`, which the browser still delivers after the tab
 * closes. For the last word a page owes the server on `pagehide`, such as ending
 * a remote shell; an ordinary request sent then is cancelled with the page.
 * Scoped like {@link scopedLambdaClient}.
 *
 * Create it while the page is alive and keep it: the headers are resolved here,
 * once. The shared headers resolver loads modules on demand, and a fetch
 * that waits on it from `pagehide` starts after the page is gone and is never
 * sent. With them in hand, a call reaches `fetch` within the same task.
 */
export const createKeepaliveLambdaClient = async (workspaceId?: string | null) => {
  const headers = await (workspaceId === undefined
    ? linkOptions.headers()
    : pinWorkspaceHeaders(workspaceId)());
  return createTRPCClient<LambdaRouter>({
    links: [
      errorHandlingLink,
      httpLink({
        ...linkOptions,
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          linkOptions.fetch(input, { ...init, keepalive: true }),
        headers,
      }),
    ],
  });
};

export const lambdaQuery = createTRPCReact<LambdaRouter>();

export const lambdaQueryClient = lambdaQuery.createClient({ links });
