import type {
  AgentState,
  SandboxContextFact,
  SandboxContextSnapshot,
  SandboxPlacementFact,
  SandboxUploadedFileFact,
} from '@lobechat/agent-runtime';
import {
  formatSandboxStoragePrompt,
  formatUploadedFilesPrompt,
  SANDBOX_UPLOADED_FILES_DIR,
} from '@lobechat/builtin-tool-cloud-sandbox';
import type { ContextFactProviders } from '@lobechat/mecha';
import type { RuntimeAdditionalContextFragment } from '@lobechat/types';

import type { RuntimeExecutorContext } from '@/server/modules/AgentRuntime/context';
import { redisService } from '@/server/services/redis';

/**
 * Keeping the cloud-sandbox blocks of the system prompt byte-stable.
 *
 * `{{sandbox_workspace}}` (where the sandbox works) and
 * `{{sandbox_uploaded_files}}` (what the user uploaded) sit in the
 * cloud-sandbox tool's system role, at the very start of the prompt. Resolving
 * them live each step meant clearing or switching the topic's folder, or
 * uploading a file — even while a run streamed — rewrote the prefix, and every
 * later request of the conversation missed the provider prompt cache.
 *
 * They render from a snapshot instead, and a change since is said further back:
 *
 *   msg[0] system  ← snapshot values, never rewritten while the cache is warm
 *   user msg #2    ← <sandbox_changes> on the turn that first saw the change,
 *                    replayed verbatim on every later turn
 *   tail           ← <sandbox_changes> while a change made mid-run has no
 *                    user message yet; re-rendered each step after the prefix
 *
 * Mirrors the skill index (`resolveSkillIndex`): later steps of a run reuse the
 * snapshot the run pinned; a run's first step continues the conversation's
 * stored snapshot while the cache can still be warm; otherwise (no snapshot, a
 * cold gap, or a history compression) it takes a fresh one.
 *
 * The cloud-sandbox runtime keeps resolving the live placement and files, so
 * the notes, not the prefix, tell the model where its commands now land.
 */

type FactKey = 'placement' | 'uploadedFiles';
type FactValue<K extends FactKey> = K extends 'placement'
  ? SandboxPlacementFact
  : SandboxUploadedFileFact[];

interface TurnMessage {
  createdAt?: Date | number | string;
  id?: string;
  role: string;
}

const FACT_KEYS: FactKey[] = ['placement', 'uploadedFiles'];

const toEpochMs = (value: TurnMessage['createdAt']): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : undefined;
  }
  return undefined;
};

const latestCompressionId = (messages: TurnMessage[]): string | undefined =>
  messages.findLast((m) => m.role === 'compressedGroup')?.id;

const isFact = (value: unknown) =>
  value === undefined ||
  (!!value &&
    typeof value === 'object' &&
    Array.isArray((value as SandboxContextFact<unknown>).notes));

const isSnapshot = (value: unknown): value is SandboxContextSnapshot => {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as SandboxContextSnapshot;
  return typeof snapshot.takenAt === 'string' && FACT_KEYS.every((key) => isFact(snapshot[key]));
};

const toFileFacts = (files: SandboxUploadedFileFact[]): SandboxUploadedFileFact[] =>
  files.map(({ name, size }) => ({ name, size }));

const byNameThenSize = (a: SandboxUploadedFileFact, b: SandboxUploadedFileFact) =>
  String(a.name).localeCompare(String(b.name)) || (a.size ?? -1) - (b.size ?? -1);

/** Order-insensitive for file lists: a reordered query is not a change. */
const comparable = (key: FactKey, value: unknown) =>
  JSON.stringify(
    key === 'uploadedFiles' && Array.isArray(value)
      ? toFileFacts(value).sort(byNameThenSize)
      : (value ?? null),
  );

const sameValue = (key: FactKey, a: unknown, b: unknown) =>
  comparable(key, a) === comparable(key, b);

// ---------------------------------------------------------------------------
// Pure decisions
// ---------------------------------------------------------------------------

export interface SandboxContextBase {
  /** The user message whose turn continues a stored snapshot; changes are noted on it. */
  continuingOn?: string;
  /** The snapshot was taken or continued by this step: pin it for the run. */
  pin: boolean;
  snapshot: SandboxContextSnapshot;
}

/** Pick the snapshot a step starts from. */
export const chooseSandboxContextBase = ({
  cacheTtlMs,
  messages,
  now,
  pinned,
  stored,
}: {
  cacheTtlMs: number;
  messages: TurnMessage[];
  now: Date;
  pinned?: unknown;
  stored?: unknown;
}): SandboxContextBase => {
  const compressionId = latestCompressionId(messages);

  if (isSnapshot(pinned) && pinned.compressionId === compressionId) {
    return { pin: false, snapshot: pinned };
  }

  const lastUserIndex = messages.findLastIndex((m) => m.role === 'user');
  const lastUser = messages[lastUserIndex];
  const triggeredAt = toEpochMs(lastUser?.createdAt);
  const previousAt = toEpochMs(messages[lastUserIndex - 1]?.createdAt);
  const warm =
    triggeredAt !== undefined && previousAt !== undefined && triggeredAt - previousAt <= cacheTtlMs;

  if (
    !pinned &&
    warm &&
    lastUser?.id &&
    isSnapshot(stored) &&
    stored.compressionId === compressionId
  ) {
    return { continuingOn: lastUser.id, pin: true, snapshot: stored };
  }

  return {
    pin: true,
    snapshot: { ...(compressionId && { compressionId }), takenAt: now.toISOString() },
  };
};

/** What the model last read for a fact: its newest visible note, else the snapshot value. */
const effectiveValue = <T>(fact: SandboxContextFact<T>, visibleIds: Set<string>): T | null => {
  const note = fact.notes.findLast((n) => visibleIds.has(n.messageId));
  return note ? note.value : fact.value;
};

export interface AppliedSandboxFact<K extends FactKey> {
  /** What the system prompt renders for this fact. */
  rendered: FactValue<K> | null;
  snapshot: SandboxContextSnapshot;
  /** The live value still differs from what the model read: say it at the tail. */
  tail?: { value: FactValue<K> | null };
}

/**
 * Fold one live fact into the snapshot. The system prompt keeps the snapshot
 * value; a turn continuing the snapshot notes the difference on its user
 * message (once); whatever still differs goes to the tail.
 *
 * @returns the same snapshot object when nothing was added.
 */
export const applySandboxFact = <K extends FactKey>(
  snapshot: SandboxContextSnapshot,
  key: K,
  live: FactValue<K> | null,
  { continuingOn, visibleIds }: { continuingOn?: string; visibleIds: Set<string> },
): AppliedSandboxFact<K> => {
  const existing = snapshot[key] as SandboxContextFact<FactValue<K>> | undefined;

  // First time this conversation resolves the fact (e.g. the tool was just
  // enabled — which changes the prompt anyway): it joins the snapshot as is.
  if (!existing) {
    return { rendered: live, snapshot: { ...snapshot, [key]: { notes: [], value: live } } };
  }

  let fact = existing;
  if (
    continuingOn &&
    !fact.notes.some((n) => n.messageId === continuingOn) &&
    !sameValue(key, effectiveValue(fact, visibleIds), live)
  ) {
    fact = { ...fact, notes: [...fact.notes, { messageId: continuingOn, value: live }] };
  }

  const visibleAfter = continuingOn ? new Set([...visibleIds, continuingOn]) : visibleIds;
  const differs = !sameValue(key, effectiveValue(fact, visibleAfter), live);

  return {
    rendered: fact.value,
    snapshot: fact === existing ? snapshot : { ...snapshot, [key]: fact },
    ...(differs && { tail: { value: live } }),
  };
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

type SandboxChangeSet = {
  placement?: { value: SandboxPlacementFact | null };
  uploadedFiles?: { value: SandboxUploadedFileFact[] | null };
};

/** Render one set of changes. Deterministic, so a replayed note keeps its bytes. */
export const formatSandboxChanges = (changes: SandboxChangeSet): string => {
  const sections: string[] = [];
  if (changes.placement) {
    sections.push(
      [
        'The sandbox workspace changed. This replaces the sandbox workspace description in the system prompt; follow it for every command and file operation from now on.',
        formatSandboxStoragePrompt(changes.placement.value ?? undefined),
      ].join('\n'),
    );
  }
  if (changes.uploadedFiles) {
    const files = formatUploadedFilesPrompt(changes.uploadedFiles.value ?? []);
    sections.push(
      [
        'The files uploaded to the sandbox changed. This replaces the uploaded-files list in the system prompt.',
        files ||
          `No user-uploaded files are synced into \`${SANDBOX_UPLOADED_FILES_DIR}\` anymore.`,
      ].join('\n'),
    );
  }
  return sections.join('\n\n');
};

/** The notes of a snapshot, rendered and keyed by the user message each belongs to. */
export const sandboxChangesByMessage = (
  snapshot: SandboxContextSnapshot,
): Record<string, string> | undefined => {
  const byMessage = new Map<string, SandboxChangeSet>();
  for (const key of FACT_KEYS) {
    for (const note of snapshot[key]?.notes ?? []) {
      const set = byMessage.get(note.messageId) ?? {};
      byMessage.set(note.messageId, { ...set, [key]: { value: note.value } });
    }
  }
  if (byMessage.size === 0) return undefined;
  return Object.fromEntries(
    [...byMessage].map(([messageId, set]) => [messageId, formatSandboxChanges(set)]),
  );
};

export const sandboxChangesTailFragment = (
  changes: SandboxChangeSet,
): RuntimeAdditionalContextFragment => ({
  content: { text: formatSandboxChanges(changes), type: 'text' },
  placement: 'virtual_tail',
  wrapper: { tag: 'sandbox_changes' },
});

// ---------------------------------------------------------------------------
// Server wiring
// ---------------------------------------------------------------------------

export interface SandboxContextTurn {
  /** Prompt-cache TTL of the provider the step calls. */
  cacheTtlMs: number;
  messages: TurnMessage[];
  /** The messages left after history truncation, when the agent limits history. */
  visibleMessages?: TurnMessage[];
}

export interface SandboxContextOutcome {
  /** Rendered notes keyed by the user message each belongs to. */
  changesByMessage?: Record<string, string>;
  /** Changes not yet on any user message (made mid-run). */
  tail?: RuntimeAdditionalContextFragment;
}

/**
 * Wraps the fact providers so the cloud-sandbox facts answer from the
 * snapshot, and settles the snapshot once the facts are gathered: `finish`
 * pins it on the run and keeps it for the next run, and returns the notes.
 *
 * Nothing is read or written when the step never asks for a sandbox fact.
 */
export const createSandboxContextResolver = ({
  agentId,
  ctx,
  now = new Date(),
  state,
  turn,
}: {
  agentId?: string;
  ctx: RuntimeExecutorContext;
  now?: Date;
  state: AgentState;
  turn: SandboxContextTurn;
}) => {
  const pinned = state.binding?.sandboxContext;
  const topicId = state.origin?.topicId ?? ctx.topicId;
  const scope =
    topicId && agentId ? { agentId, threadId: state.origin?.threadId, topicId } : undefined;
  const visibleIds = new Set(
    (turn.visibleMessages ?? turn.messages).flatMap((m) => (m.id ? [m.id] : [])),
  );

  let base: Promise<SandboxContextBase> | undefined;
  const loadBase = () =>
    (base ??= (async () => {
      // Only a run's first step may continue the stored snapshot.
      const stored = !pinned && scope ? await redisService.sandboxContext.get(scope) : undefined;
      return chooseSandboxContextBase({
        cacheTtlMs: turn.cacheTtlMs,
        messages: turn.messages,
        now,
        pinned,
        stored,
      });
    })());

  let current: SandboxContextSnapshot | undefined;
  const tail: SandboxChangeSet = {};

  const resolveFact = async <K extends FactKey>(
    key: K,
    live: FactValue<K> | null,
  ): Promise<FactValue<K> | null> => {
    const { continuingOn, snapshot } = await loadBase();
    const applied = applySandboxFact(current ?? snapshot, key, live, { continuingOn, visibleIds });
    current = applied.snapshot;
    if (applied.tail) (tail as Record<string, unknown>)[key] = applied.tail;
    return applied.rendered;
  };

  return {
    wrap: (providers: ContextFactProviders): ContextFactProviders => {
      const { listSandboxFiles, resolveSandboxPersistence } = providers;
      return {
        ...providers,
        ...(resolveSandboxPersistence && {
          resolveSandboxPersistence: async () =>
            (await resolveFact('placement', (await resolveSandboxPersistence()) ?? null)) ??
            undefined,
        }),
        ...(listSandboxFiles && {
          listSandboxFiles: async (id: string) =>
            (await resolveFact('uploadedFiles', toFileFacts((await listSandboxFiles(id)) ?? []))) ??
            undefined,
        }),
      };
    },

    finish: async (): Promise<SandboxContextOutcome> => {
      if (!base || !current) return {};
      const { continuingOn, pin, snapshot: start } = await base;
      if (pin || current !== start) {
        ctx.bindSandboxContext?.(current);
        const storedUnchanged = continuingOn !== undefined && current === start;
        if (scope && !storedUnchanged) await redisService.sandboxContext.set(scope, current);
      }
      const changesByMessage = sandboxChangesByMessage(current);
      return {
        ...(changesByMessage && { changesByMessage }),
        ...((tail.placement || tail.uploadedFiles) && { tail: sandboxChangesTailFragment(tail) }),
      };
    },
  };
};
