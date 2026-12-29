# Cloud reasoning, device execution: run context delegation

## Goal and boundaries

A Cloud agent can execute a local skill using `lh device exec`. Its shell must
inherit the current topic, operation, workspace and the run's authorized
LobeHub API identity. Ordinary device commands, direct Desktop/Connect agent
execution, file operations, and the existing gateway authorization protocol
must retain their behavior. Cloud execution requests the signed delegation
claims automatically; an old OIDC issuer's explicit unsupported-claim error
retries the same issuer without those claims. No environment switch is required.
This is an additive canary experiment; it is not a production rollout and does not move computation or credentials between
providers.

## Current failure

The caller uses its own JWT to open the device relay. The relay forwards only
explicit command environment variables. A local script that receives
`LOBEHUB_TOPIC_ID` and `LOBEHUB_OPERATION_ID` without a run sign-in is correctly
refused by `lh`: the machine owner's stored login or API key cannot substitute
for an agent's identity. A successful cloud-side topic edit does not prove
local execution is authenticated.

## Phase 1: additive same-scope delegation

1. Opt into delegation only for a source JWT with a signed sandbox
   delegation claim or caller-capable operation claims. Ambient topic and
   operation markers do not opt in. Legacy issuer tokens, ordinary OAuth/API
   key sessions and other operation tokens keep the existing cached/pooled
   exec flow and explicit input semantics. Never infer delegated identity
   from a saved login or skill arguments.
2. Call `device.mintDeviceRunContext`. The server requires a validated
   cli-sandbox principal with a signed delegation operation claim (issued only
   by the cloud-run launch/shim, carrying both the operation and content
   workspace) or a caller-capable operation token, verifies the
   actual active operation, caller, canonical topic and workspace, excludes
   share visitors, and checks the existing device operation/exec-grant
   rules. It does **not** consume one-shot grants; the existing ticket
   issuance still does so. Reuse the existing approval path when required.
3. Sign a separate operation JWT, only with caller capabilities needed for
   ordinary LobeHub CLI work (and existing work-write capability where
   available). Bind its claims to the target device and operation/workspace,
   limit lifetime to an hour and never extend the source token's own expiry.
   Existing server-side run validity and membership checks apply to every
   subsequent API call. A bearer credential is not hardware proof of possession:
   the target machine and processes are within the authorized trust boundary.
4. Deliver the canonical identity fields and delegated JWT only in the
   remote command's environment. No general environment copying; no source
   user JWT/ambient API key/credential file copied. The command can still
   pass normal explicit `-e` values and matching legacy run IDs.
   Resolve the workspace from the signed source token when absent in env;
   reject conflicting env or target scope. Refuse reserved-context overrides and arbitrary gateway URLs, and obtain
   the gateway from the authenticated server rather than local saved overrides.
5. Existing gateway ticket issuance and RBEP transport remain unchanged.
   Contextual exec opens a fresh relay rather than using a principal-keyed
   pooled connection or cached ticket. This isolates concurrent runs and
   preserves single-use grant semantics. No broad legacy workspace-token
   fallback on the contextual path.
6. If an eligible source run meets an older application server, fall back
   only on a structured NOT\_FOUND **for the exact missing mint procedure**.
   Use the old cached/pooled exec and existing gateway ticket approval path.
   Send no delegated or source JWT; keep the run markers and clear any
   inherited identity so nested LobeHub API commands fail closed. Ordinary
   local commands still return their actual exit code. Authentication,
   approval, scope, missing-device and network failures never fall back.
   Old-issuer runs without a signed delegation grant do not probe the new
   endpoint at all; their previous non-delegating behavior is unchanged.

## Phase 2 (after canary acceptance)

Generalize the contextual delegation envelope beyond the initial same-scope
device exec case. In particular, independently model the run's content
workspace and the selected device's authorization pool. A workspace brain
may use a personal hand only after the gateway and server prove both scopes
without widening either. Add explicit version negotiation and consider
per-command token refresh for long-running scripts. Reuse the same context
contract for further local execution surfaces, without changing the native
device or ordinary CLI paths. Do not treat the user-supplied topic or operation
ID as an authorization capability.

## Verification

- Server: valid caller, active operation, wrong operation/topic/user/workspace,
  visitor exclusion, expired capability, denied device, no grant, no credential
  amplification, and no duplicate one-use grant consumption.
- CLI: ordinary execution unchanged, legacy matching IDs accepted, reserved
  overrides refused, exact missing procedure returns to local-only ordinary
  exec, access and other failures remain final, approval preserved.
- Rolling-version matrix: old/new CLI with old/new application server and
  old/new issuer; ordinary exec works without minting a run context, and
  only a fully compatible authorized run receives a delegated JWT. Exercise
  exact missing route independently of a missing resource and a denied grant.
- Real local loopback relay: launch the actual remote child via the existing
  WebSocket/RBEP executor and assert that it receives the delegated token and
  canonical IDs rather than the source credential; execute the nested CLI
  topic-edit command against the fixture API and assert its delegated header.
- Deployment acceptance (not part of the isolated implementation): real Cloud
  canary subscription agent with its local Desktop/Connect device. Execute a
  local script which calls a harmless LobeHub read or changes a disposable
  topic title, read back the result, then prove stale and cross-scope
  operations refuse. Verify ordinary terminal, built-in device execution,
  and reconnect/approval behavior with old clients before enabling broadly.
