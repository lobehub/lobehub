export const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';

/**
 * The `thinking` field that makes Claude drop a replayed block whose earlier conversation
 * changed, instead of failing the request. Needs {@link THINKING_BINDING_BETA} beside it: the
 * field alone is a 400.
 *
 * Only adaptive thinking takes it. An absent config is spelled out as adaptive, which is what the
 * models with this check do anyway; `undefined` means thinking is off or budgeted, so nothing may
 * be sent.
 * @see https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 */
export const resolveDropMismatchedThinking = (thinking?: { type?: string } | null) =>
  !thinking || thinking.type === 'adaptive'
    ? {
        ...thinking,
        block_binding: { prefix_mismatch_behavior: 'drop_block' as const },
        type: 'adaptive' as const,
      }
    : undefined;
