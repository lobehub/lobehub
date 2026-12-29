# Cloud reasoning, device execution: run context delegation

## Staged rollout

The Cloud Brain and local Hand need to share the current operation's authorized
LobeHub identity for nested platform commands without forwarding the source
user token or borrowing the Hand owner's saved login. Ordinary CLI/device
commands must remain unchanged during a rolling upgrade.

### Phase 1: backend contract only (this change)

- Deploy the new `device.mintDeviceRunContext` mutation with additive optional
  OIDC claim support. Do not change CLI code, automatically issue the new
  claims on current sandbox dispatch paths, or change existing client inputs.
- Validate the source run's signed operation/workspace or caller-capable
  operation credential; verify caller, active operation, canonical topic,
  workspace membership, device visibility and existing exec grant. Reject
  visitors, expired runs, and restricted API keys. Context minting does not
  consume a one-shot relay grant.
- Issue a separate short-lived token bound to the operation, workspace and
  target device. It carries only caller capabilities (and work-write when
  already authorized), never the source credential or broader ingest rights.
- Prepare optional issuer claims and existing-grant support for future opt-in
  callers; existing dispatches continue requesting exactly their previous
  token shape. An older issuer which explicitly rejects the new optional
  claims can continue issuing the former non-delegable token.
- The internal API scope registry allows the new procedure with the existing
  device-exec scope, not a new API-key permission. Keep this in phase 1 so a
  new caller cannot encounter an advertised endpoint that is always blocked.

Verify the application server and OIDC issuer are independently deployed and
can serve the new contract before introducing a caller. An old CLI should
continue using the same existing routes against both server versions.

### Phase 2: CLI and context activation (separate, not in this change)

1. Start emitting the signed delegation fields for the intended cloud runs only
   after phase 1 is available. Enable the client by verified capability/signing
   context, not by ambient topic markers or a deployment environment switch.
2. Keep the ordinary remote command path on older servers. Only a structured
   NOT\_FOUND for the exact missing new route permits local-only exec using the
   existing authorization and transport. Never downgrade on denial, network
   failure, missing device or mismatched scope. No new login or raw JWT passed
   to the Hand; nested platform calls without a delegated credential fail
   closed.
3. Ensure the warm fast-device shim does not bypass identity resolution on exec.
   Retain the existing file and ordinary command hot paths.
4. Distinguish the run's content workspace from the Hand's device-pool
   workspace, which may differ. Support cross-pool execution using existing
   device authorization and explicit server-verified binding; do not grant
   cross-workspace access to platform content by changing the token scope.
5. Review the RBEP pool key and one-use grants, default device/cwd state, and
   context resumptions. Recheck protected command routing by capability, not
   the broad presence of an operation token.

## Acceptance gates

- Phase 1: old CLI against existing and new server routes, old/new OIDC issuer
  compatibility, endpoint authorization and cross-scope denials, and no changes
  to legacy token issuance or CLI source.
- Phase 2: real old/new CLI × old/new server, cold/warm device path, Cloud Brain
  and local Hand, personal/workspace and separate Hand pool cases, file/cmd
  operations, nested platform calls, approval denial, restart/reconnect and
  credential expiry. Verify the actual released server/issuer/client versions
  separately; merge or unit tests alone are not deployment acceptance.
