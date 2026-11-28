# Source of these schemas

`rbep/v1/*.proto` are copied unchanged from needy's `proto/rbep/v1`, where
RBEP, the remote exec protocol this package serves, lives until it moves to
its own repository. They are kept in sync by hand against
`RBEP_PROTOCOL_VERSION` in `session.proto`.

- Source: <https://github.com/needy-dev/needy/tree/3e01c93e23544275cedc553c601403decd8fdb4c/proto/rbep/v1>
- Reference: <https://github.com/needy-dev/needy/blob/3e01c93e23544275cedc553c601403decd8fdb4c/docs/ai/references/architecture/2026-11-27-rbep-protocol-spec.md>
- `RBEP_PROTOCOL_VERSION`: 1.0
- Copied: 2026-11-29

Regenerate `src/generated` with `bun run generate` after copying.
