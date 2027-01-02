import type {
  MessageGlossaryRef,
  ResolvedUserMemoryEntityMatch,
  UserMemoryEntitySummary,
} from '@lobechat/types';

/** Revalidate a persisted message glossary snapshot lazily on hover/tap after 5 minutes. */
export const GLOSSARY_REF_STALE_MS = 5 * 60 * 1000;

export const toMessageGlossaryRef = (
  match: ResolvedUserMemoryEntityMatch,
  now = new Date(),
): MessageGlossaryRef => ({
  entities: match.entities.slice(0, 5).map((entity) => ({
    aiGenerated: entity.aiGenerated,
    aliases: entity.names
      .filter((n) => n.kind !== 'wrong')
      .map((n) => n.name)
      .slice(0, 5),
    description: entity.description,
    id: entity.id,
    name: entity.name,
    shortDefinition: entity.glossary?.shortDefinition ?? null,
    type: entity.type,
    url: entity.glossary?.url ?? null,
    visibility: entity.visibility,
  })),
  input: match.input,
  normalized: match.normalized,
  resolvedAt: now.toISOString(),
  status: match.status,
});

export const fromMessageGlossaryRef = (ref: MessageGlossaryRef): ResolvedUserMemoryEntityMatch => {
  const fallbackDate = new Date(ref.resolvedAt || 0);
  const entities: UserMemoryEntitySummary[] = ref.entities.map((snap) => ({
    agentId: null,
    aiGenerated: Boolean(snap.aiGenerated),
    createdAt: fallbackDate,
    description: snap.description ?? null,
    edgeCount: 0,
    glossary: {
      enabled: true,
      icon: null,
      shortDefinition: snap.shortDefinition ?? null,
      url: snap.url ?? null,
    },
    id: snap.id,
    isSelf: false,
    name: snap.name,
    names: (snap.aliases ?? []).map((alias, idx) => ({
      id: `${snap.id}:alias:${idx}`,
      kind: 'alias' as const,
      name: alias,
      normalized: alias.trim().replaceAll(/\s+/g, ' ').toLowerCase(),
      sourceMemoryId: null,
    })),
    parentEntityId: null,
    projectId: null,
    relationship: null,
    role: null,
    state: 'active',
    type: snap.type,
    updatedAt: fallbackDate,
    userId: null,
    userLocked: !snap.aiGenerated,
    userMemoryId: null,
    visibility: snap.visibility,
    workspaceId: snap.visibility === 'public' ? 'workspace' : null,
  }));

  return {
    entities,
    input: ref.input,
    normalized: ref.normalized,
    status: ref.status,
  };
};

export const isGlossaryRefStale = (ref: MessageGlossaryRef, nowMs = Date.now()): boolean => {
  const parsed = Date.parse(ref.resolvedAt);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > GLOSSARY_REF_STALE_MS;
};

const snapshotFingerprint = (
  status: MessageGlossaryRef['status'],
  entities: MessageGlossaryRef['entities'],
) => JSON.stringify({ entities, status });

export const isSameGlossaryRefSnapshot = (
  existing: MessageGlossaryRef | undefined,
  match: ResolvedUserMemoryEntityMatch,
): boolean => {
  if (!existing) return false;
  const next = toMessageGlossaryRef(match);
  return (
    snapshotFingerprint(existing.status, existing.entities) ===
    snapshotFingerprint(next.status, next.entities)
  );
};
