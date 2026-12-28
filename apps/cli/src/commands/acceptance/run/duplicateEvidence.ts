import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  readTerminalEvidenceMetadata,
  TERMINAL_ARTIFACT_KEYS,
} from '@lobechat/utils/verify/terminalEvidence';

import { loadTerminalBundle, terminalBundleDir } from '../../../utils/terminalEvidence/bundle';
import {
  evidenceTypeForFile,
  INLINE_TEXT_EVIDENCE_LIMIT,
  INLINE_TEXT_EVIDENCE_TYPES,
  reportEvidence,
} from '../utils';

export interface StoredEvidenceLike {
  content?: string | null;
  fileHash?: string | null;
  fileId?: string | null;
  metadata?: unknown;
  terminalArtifacts?: Record<string, { sha256?: string | null } | undefined> | null;
  type?: string;
}

export interface ExistingAcceptanceCheckEvidence {
  evidence?: StoredEvidenceLike[] | null;
  id: string;
  planItem?: { id?: string; sourceCriterionId?: string | null } | null;
  resultRound?: number | null;
  supersededIds?: string[] | null;
  timeline?: { evidence?: StoredEvidenceLike[] | null; roundIndex?: number | null }[] | null;
}

export interface UnchangedEvidenceCheck {
  checkItemId: string;
  evidenceCount: number;
  previousRound: number | null;
}

const sha256Hex = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/**
 * Compute a content fingerprint for evidence already stored on the server.
 * Returns null when the content cannot be verified (legacy hashless file,
 * older server omitting `fileHash`, or document-only evidence) so callers
 * never block on unverified guesses like filenames.
 */
export const storedEvidenceFingerprint = (evidence: StoredEvidenceLike): string | null => {
  if (evidence.type === 'terminal') {
    const terminal = readTerminalEvidenceMetadata(evidence.metadata);
    const transcriptHash =
      typeof evidence.content === 'string' && evidence.content.length > 0
        ? sha256Hex(Buffer.from(evidence.content, 'utf8'))
        : typeof evidence.fileHash === 'string' && evidence.fileHash.length > 0
          ? evidence.fileHash.toLowerCase()
          : null;
    if (!transcriptHash) return null;

    const artifactParts: string[] = [];
    for (const key of [...TERMINAL_ARTIFACT_KEYS].sort()) {
      const sha = evidence.terminalArtifacts?.[key]?.sha256 ?? terminal?.artifacts?.[key]?.sha256;
      if (typeof sha === 'string' && sha.length > 0) {
        artifactParts.push(`${key}=${sha.toLowerCase()}`);
      }
    }
    return `terminal:${transcriptHash}:${artifactParts.join(',')}`;
  }

  if (typeof evidence.fileHash === 'string' && evidence.fileHash.length > 0) {
    return `sha256:${evidence.fileHash.toLowerCase()}`;
  }

  if (!evidence.fileId && typeof evidence.content === 'string' && evidence.content.length > 0) {
    return `sha256:${sha256Hex(Buffer.from(evidence.content, 'utf8'))}`;
  }

  return null;
};

/**
 * Compute the matching content fingerprint for a local evidence path without
 * uploading or downloading anything. Mirrors `uploadReportEvidence` inline-text
 * semantics so small text files match their stored `content` hash.
 */
export const localEvidenceFingerprint = (absolutePath: string): string | null => {
  if (terminalBundleDir(absolutePath)) {
    try {
      const bundle = loadTerminalBundle(absolutePath);
      const transcriptHash = sha256Hex(Buffer.from(bundle.transcript, 'utf8'));
      const artifactParts: string[] = [];
      for (const key of [...TERMINAL_ARTIFACT_KEYS].sort()) {
        const sha = bundle.metadata.artifacts[key]?.sha256;
        if (typeof sha === 'string' && sha.length > 0) {
          artifactParts.push(`${key}=${sha.toLowerCase()}`);
        }
      }
      return `terminal:${transcriptHash}:${artifactParts.join(',')}`;
    } catch {
      return null;
    }
  }

  try {
    if (!statSync(absolutePath).isFile()) return null;
    const buffer = readFileSync(absolutePath);
    const type = evidenceTypeForFile(absolutePath);
    if (INLINE_TEXT_EVIDENCE_TYPES.has(type) && !buffer.includes(0)) {
      const text = buffer.toString('utf8');
      if (text.length > 0 && text.length < INLINE_TEXT_EVIDENCE_LIMIT) {
        return `sha256:${sha256Hex(Buffer.from(text, 'utf8'))}`;
      }
    }
    return `sha256:${sha256Hex(buffer)}`;
  } catch {
    return null;
  }
};

const findExistingCheck = (
  existingChecks: ExistingAcceptanceCheckEvidence[],
  checkItemId: string,
  sourceCriterionId?: string | null,
) =>
  existingChecks.find(
    (check) =>
      check.id === checkItemId ||
      check.planItem?.id === checkItemId ||
      (sourceCriterionId != null &&
        (check.id === sourceCriterionId ||
          check.planItem?.sourceCriterionId === sourceCriterionId)) ||
      Boolean(check.supersededIds?.includes(checkItemId)),
  );

/**
 * Find follow-up round checks whose entire submitted evidence set already
 * matches the check's latest stored round with no new artifact at all.
 *
 * Reusing a previous `before` baseline image alongside a new `after` capture
 * is intentionally allowed because at least one file produces a new fingerprint.
 */
export const findUnchangedEvidenceChecks = (params: {
  cases: { case: { evidence?: unknown }; checkItemId: string }[];
  dir: string;
  existingChecks: ExistingAcceptanceCheckEvidence[] | null | undefined;
  plan?: { id: string; sourceCriterionId?: string | null }[];
}): UnchangedEvidenceCheck[] => {
  const { cases, dir, existingChecks, plan } = params;
  if (!existingChecks?.length) return [];

  const planById = new Map((plan ?? []).map((item) => [item.id, item]));
  const offenders: UnchangedEvidenceCheck[] = [];

  for (const { case: c, checkItemId } of cases) {
    const inputs = reportEvidence(c?.evidence);
    if (inputs.length === 0) continue;

    const sourceCriterionId = planById.get(checkItemId)?.sourceCriterionId;
    const existing = findExistingCheck(existingChecks, checkItemId, sourceCriterionId);
    if (!existing) continue;

    const previousEvidence = existing.evidence ?? existing.timeline?.at(-1)?.evidence ?? [];
    const previousFingerprints = new Set(
      previousEvidence.map(storedEvidenceFingerprint).filter((fp): fp is string => fp !== null),
    );
    if (previousFingerprints.size === 0) continue;

    let allUnchanged = true;
    for (const input of inputs) {
      const fp = localEvidenceFingerprint(path.resolve(dir, input.path));
      if (!fp || !previousFingerprints.has(fp)) {
        allUnchanged = false;
        break;
      }
    }

    if (allUnchanged) {
      offenders.push({
        checkItemId,
        evidenceCount: inputs.length,
        previousRound: existing.resultRound ?? existing.timeline?.at(-1)?.roundIndex ?? null,
      });
    }
  }

  return offenders;
};

export const formatUnchangedEvidenceError = (offenders: UnchangedEvidenceCheck[]): string[] => {
  const summary = offenders
    .map(
      ({ checkItemId, evidenceCount, previousRound }) =>
        `${checkItemId} (round ${previousRound ?? '?'}, ${evidenceCount} file${evidenceCount === 1 ? '' : 's'})`,
    )
    .join(', ');
  return [
    `These check(s) only re-upload evidence identical to their previous round with no new artifact: ${summary}.`,
    '  Omit unchanged checks from `plan[]` and `cases[]` in follow-up rounds so the acceptance view keeps their previous round results (reusing a `before` baseline alongside a new `after` capture is allowed).',
  ];
};
