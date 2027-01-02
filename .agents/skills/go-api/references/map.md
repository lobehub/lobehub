# Where Go and TypeScript answer the same

## Methods

| tRPC procedure             | Method in Go                     | TypeScript                                                   | Go                                                                             | Shared cases                                                               |
| -------------------------- | -------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `message.rankModels`       | `StatsService/RankModels`        | `packages/database/src/models/message/stats.ts` `rankModels` | `go/pkg/api/stats/stats.go`, `go/pkg/api/store/queries/stats.sql` `RankModels` | `packages/database/src/models/__tests__/messages/bothLanguages/stats.json` |
| `message.getHeatmaps`      | `StatsService/GetMessageHeatmap` | same file, `getHeatmaps`                                     | same files, `CountMessagesByDay`                                               | same                                                                       |
| `message.getTokenHeatmaps` | `StatsService/GetTokenHeatmap`   | same file, `getTokenHeatmaps`                                | same files, `SumTokensByDay`                                                   | same                                                                       |

## Only in Go

`DeviceKeyService`, the keys of devices for advanced security, has no procedure. Changing it needs no change of tRPC, but these belong together:

| Behavior                  | TypeScript                                                                                                                                                          | Go                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| What a device signs       | `packages/device-key/src/protocol.ts`, cases in `packages/device-key/src/bothLanguages/signatures.json`                                                             | `go/pkg/api/devicekey/signature.go` |
| The master key, encrypted | `masterKeySharePayload` in `packages/device-key/src/protocol.ts`, `packages/device-key/src/seal.ts`, case in `packages/device-key/src/bothLanguages/masterKey.json` | `go/pkg/api/devicekey/masterkey.go` |
| Recovering the master key | `packages/device-key/src/recovery.ts`, case in `packages/device-key/src/bothLanguages/masterKeyRecovery.json`                                                       | `go/pkg/api/devicekey/recovery.go`  |
| Asking for a passkey      | `packages/device-key/src/passkey.ts`                                                                                                                                | `go/pkg/api/devicekey/recovery.go`  |
| Where the keys are        | none: Redis, for as long as the feature is tried out                                                                                                                | `go/pkg/api/devicekey/store.go`     |
| The calls of the app      | `src/services/deviceKey.ts`, with `packages/trpc/src/goApi/client.ts`                                                                                               | `go/pkg/api/devicekey/devicekey.go` |

`PasskeyService` has no procedure either. It lists what Better Auth keeps in the table `passkey`, for the apps, which have no session of the website:

| Behavior                   | TypeScript                                                                               | Go                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Which passkeys a user has  | written by `src/libs/better-auth/plugins/passkey.ts`                                     | `go/pkg/api/passkey/passkey.go`, `go/pkg/api/store/queries/passkey.sql` |
| The domain an app asks for | `passkeyDomain` of the server config, from `src/libs/better-auth/utils/passkeyDomain.ts` | none: each passkey has its own                                          |
| The calls of the app       | `src/services/passkey.ts`                                                                | `go/pkg/api/passkey/passkey.go`                                         |

## Which rows a query sees

Written out in each SQL query in Go.

| Condition                                    | TypeScript                                        |
| -------------------------------------------- | ------------------------------------------------- |
| The user's own rows, or those of a workspace | `packages/database/src/utils/workspace.ts`        |
| Topics that somebody else keeps private      | `packages/database/src/models/message/scope.ts`   |
| Nothing deleted                              | `packages/database/src/utils/softDelete.ts`       |
| Nothing of visitors of a share               | `packages/database/src/utils/shareVisitor.ts`     |
| Nothing copied from another topic            | `packages/database/src/utils/copiedTranscript.ts` |
| The time range                               | `packages/database/src/utils/genWhere.ts`         |

## Around them

| Behavior                                    | TypeScript                                                                                                              | Go                                                                         |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| The protocol                                | `packages/proto/src/gen/lobehub/api`                                                                                    | `go/gen/lobehub/api`, both from `proto/lobehub/api/v1`                     |
| Which procedure is which method             | `packages/trpc/src/goApi/methods.ts`                                                                                    | `go/pkg/api/server/server.go` mounts the services                          |
| The answer in the form of tRPC              | `packages/trpc/src/goApi/calls.ts`, errors in `packages/trpc/src/goApi/codes.ts`                                        | the codes of Connect                                                       |
| Whether an account is active                | `src/libs/oidc-provider/access-control.ts`                                                                              | `go/pkg/api/identity/identity.go`, `go/pkg/api/store/queries/identity.sql` |
| Which workspace a request is about          | `wsCompatProcedure` in `packages/business-server/src/trpc-middlewares/workspaceAuth.ts`, which a deployment can replace | same                                                                       |
| Which credentials count, and in which order | `packages/trpc/src/lambda/context.ts`, tokens in `src/libs/oidc-provider/jwt.ts`                                        | `go/pkg/api/identity/identity.go`                                          |
| The cookie of a session                     | Better Auth, `src/libs/better-auth/define-config.ts`, cases in `src/libs/better-auth/bothLanguages/session.json`        | `go/pkg/api/identity/website.go`, `go/pkg/api/store/queries/identity.sql`  |
| The path `/rpc`                             | `apps/server/src/services/goApi/forward.ts`, `apps/desktop/src/main/const/protocol.ts`                                  | `go/pkg/api/server/server.go`                                              |
| Settings                                    | `packages/env/src/goApi.ts`                                                                                             | `go/pkg/api/server/config.go`                                              |
| The choice of the user                      | `src/features/Settings/labs/features.ts`                                                                                | none                                                                       |
