import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeTerminalBundle } from '../../../utils/terminalEvidence/bundle';
import {
  type ExistingAcceptanceCheckEvidence,
  findUnchangedEvidenceChecks,
  formatUnchangedEvidenceError,
  localEvidenceFingerprint,
  storedEvidenceFingerprint,
} from './duplicateEvidence';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

describe('duplicateEvidence', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'lh-dup-ev-'));
  });

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  const writeAsset = (name: string, content: Buffer | string) => {
    const filePath = path.join(dir, name);
    writeFileSync(filePath, content);
    return { hash: sha256(content), path: name };
  };

  it('allows the first round when no existing checks exist', () => {
    const shot = writeAsset('c1.png', Buffer.from('png-1'));
    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: shot.path }] }, checkItemId: 'c1' }],
        dir,
        existingChecks: undefined,
      }),
    ).toEqual([]);
    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: shot.path }] }, checkItemId: 'c1' }],
        dir,
        existingChecks: [],
      }),
    ).toEqual([]);
  });

  it('allows a brand-new check in a follow-up round', () => {
    const shot = writeAsset('c2.png', Buffer.from('png-2'));
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      { evidence: [{ fileHash: sha256('old'), fileId: 'f1', type: 'screenshot' }], id: 'c1' },
    ];
    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: shot.path }] }, checkItemId: 'c2' }],
        dir,
        existingChecks,
      }),
    ).toEqual([]);
  });

  it('flags a check whose re-uploaded files all match the previous round even when renamed or prefixed', () => {
    const renamed = writeAsset('c1-round3-copy.png', Buffer.from('same-bytes'));
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      {
        evidence: [{ fileHash: renamed.hash, fileId: 'f-old', type: 'screenshot' }],
        id: 'criterion-1',
        planItem: { id: 'c1', sourceCriterionId: 'criterion-1' },
        resultRound: 2,
      },
    ];

    const offenders = findUnchangedEvidenceChecks({
      cases: [
        {
          case: {
            evidence: [{ description: '[复用第 2 轮] 搜索结果', path: renamed.path }],
          },
          checkItemId: 'c1',
        },
      ],
      dir,
      existingChecks,
      plan: [{ id: 'c1', sourceCriterionId: 'criterion-1' }],
    });

    expect(offenders).toEqual([{ checkItemId: 'c1', evidenceCount: 1, previousRound: 2 }]);
    const message = formatUnchangedEvidenceError(offenders).join('\n');
    expect(message).toContain('c1 (round 2, 1 file)');
    expect(message).toContain('plan[]');
    expect(message).toContain('cases[]');
  });

  it('flags a strict subset of previous round files when nothing new is attached', () => {
    const before = writeAsset('c1-before.png', Buffer.from('before-bytes'));
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      {
        evidence: [
          { fileHash: before.hash, fileId: 'f1', type: 'screenshot' },
          { fileHash: sha256(Buffer.from('after-bytes')), fileId: 'f2', type: 'screenshot' },
        ],
        id: 'c1',
        resultRound: 1,
      },
    ];

    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: before.path }] }, checkItemId: 'c1' }],
        dir,
        existingChecks,
      }),
    ).toEqual([{ checkItemId: 'c1', evidenceCount: 1, previousRound: 1 }]);
  });

  it('allows reusing a previous before baseline screenshot alongside a new after screenshot', () => {
    const before = writeAsset('c5-before.png', Buffer.from('clean-baseline'));
    const afterNew = writeAsset('c5-after.png', Buffer.from('round-3-fix'));
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      {
        evidence: [
          { fileHash: before.hash, fileId: 'f-before', type: 'screenshot' },
          {
            fileHash: sha256(Buffer.from('round-2-bug')),
            fileId: 'f-after-old',
            type: 'screenshot',
          },
        ],
        id: 'c5',
        resultRound: 2,
      },
    ];

    expect(
      findUnchangedEvidenceChecks({
        cases: [
          {
            case: { evidence: [{ path: before.path }, { path: afterNew.path }] },
            checkItemId: 'c5',
          },
        ],
        dir,
        existingChecks,
      }),
    ).toEqual([]);
  });

  it('allows reusing an old screenshot alongside a new inline text log', () => {
    const before = writeAsset('c5-shot.png', Buffer.from('same-shot'));
    const logFile = writeAsset('c5-check.log', 'new log output from round 3');
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      {
        evidence: [{ fileHash: before.hash, fileId: 'f1', type: 'screenshot' }],
        id: 'c5',
        resultRound: 2,
      },
    ];

    expect(
      findUnchangedEvidenceChecks({
        cases: [
          {
            case: { evidence: [{ path: before.path }, { path: logFile.path }] },
            checkItemId: 'c5',
          },
        ],
        dir,
        existingChecks,
      }),
    ).toEqual([]);
  });

  it('flags identical inline text evidence and allows modified text', () => {
    const text = 'inline observation output';
    const file = writeAsset('check.txt', text);
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      { evidence: [{ content: text, fileId: null, type: 'text' }], id: 'c3', resultRound: 1 },
    ];

    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: file.path }] }, checkItemId: 'c3' }],
        dir,
        existingChecks,
      }),
    ).toEqual([{ checkItemId: 'c3', evidenceCount: 1, previousRound: 1 }]);

    const updated = writeAsset('check-new.txt', 'updated observation output');
    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: updated.path }] }, checkItemId: 'c3' }],
        dir,
        existingChecks,
      }),
    ).toEqual([]);
  });

  it('compares terminal evidence bundles by transcript and artifact hashes', () => {
    const bundleDir = path.join(dir, 'term-r1');
    const copiedDir = path.join(dir, 'term-copy');
    const changedDir = path.join(dir, 'term-r2');
    mkdirSync(bundleDir, { recursive: true });
    mkdirSync(changedDir, { recursive: true });
    const draft = {
      capture: {
        capturer: { name: 'lh', version: '1.0.0' },
        mode: 'pipe' as const,
        streamLayout: 'separate' as const,
        terminal: null,
        timing: 'unavailable' as const,
      },
      execution: {
        command: 'echo ok',
        cwd: '/tmp',
        durationMs: 10,
        environmentSummary: {},
        error: null,
        exitCode: 0,
        finishedAt: '2026-12-24T00:00:01.000Z',
        outcome: 'exited' as const,
        signal: null,
        startedAt: '2026-12-24T00:00:00.000Z',
      },
      processing: { missingFields: [], notes: [], redactions: [], truncation: [] },
      source: { kind: 'captured' as const, originalRecordRef: null, originalTool: null },
      version: 1 as const,
    };
    const written = writeTerminalBundle(bundleDir, draft, { stdout: 'ok\n' });
    cpSync(bundleDir, copiedDir, { recursive: true });
    writeTerminalBundle(
      changedDir,
      {
        ...draft,
        execution: { ...draft.execution, startedAt: '2026-12-24T00:05:00.000Z' },
      },
      { stdout: 'ok\n' },
    );

    const stored = {
      content: written.transcript,
      fileId: null,
      metadata: { terminal: written.metadata },
      terminalArtifacts: {
        stdout: { sha256: written.metadata.artifacts.stdout!.sha256 },
      },
      type: 'terminal',
    };
    expect(localEvidenceFingerprint(copiedDir)).toBe(storedEvidenceFingerprint(stored));
    expect(localEvidenceFingerprint(changedDir)).not.toBe(storedEvidenceFingerprint(stored));
  });

  it('never false-positives on missing local files or legacy records lacking fileHash', () => {
    const shot = writeAsset('c4.png', Buffer.from('same-bytes'));
    const hashlessExisting: ExistingAcceptanceCheckEvidence[] = [
      { evidence: [{ fileHash: null, fileId: 'f-legacy', type: 'screenshot' }], id: 'c4' },
    ];
    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: shot.path }] }, checkItemId: 'c4' }],
        dir,
        existingChecks: hashlessExisting,
      }),
    ).toEqual([]);

    const hashedExisting: ExistingAcceptanceCheckEvidence[] = [
      { evidence: [{ fileHash: shot.hash, fileId: 'f1', type: 'screenshot' }], id: 'c4' },
    ];
    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: 'missing.png' }] }, checkItemId: 'c4' }],
        dir,
        existingChecks: hashedExisting,
      }),
    ).toEqual([]);
  });

  it('reports only unchanged checks in a mixed round and ignores empty previous evidence', () => {
    const c1 = writeAsset('c1.png', Buffer.from('c1-old'));
    const c2New = writeAsset('c2.png', Buffer.from('c2-new'));
    const c3 = writeAsset('c3.png', Buffer.from('c3-old'));
    const c4Empty = writeAsset('c4.png', Buffer.from('c4-r1'));
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      {
        evidence: [{ fileHash: c1.hash, fileId: 'f1', type: 'screenshot' }],
        id: 'c1',
        resultRound: 2,
      },
      {
        evidence: [{ fileHash: sha256('c2-old'), fileId: 'f2', type: 'screenshot' }],
        id: 'c2',
        resultRound: 2,
      },
      {
        evidence: [{ fileHash: c3.hash, fileId: 'f3', type: 'screenshot' }],
        id: 'c3',
        resultRound: 2,
      },
      {
        evidence: [],
        id: 'c4',
        resultRound: 2,
        timeline: [
          {
            evidence: [{ fileHash: c4Empty.hash, fileId: 'f4', type: 'screenshot' }],
            roundIndex: 1,
          },
        ],
      },
    ];

    expect(
      findUnchangedEvidenceChecks({
        cases: [
          { case: { evidence: [{ path: c1.path }] }, checkItemId: 'c1' },
          { case: { evidence: [{ path: c2New.path }] }, checkItemId: 'c2' },
          { case: { evidence: [{ path: c3.path }] }, checkItemId: 'c3' },
          { case: { evidence: [{ path: c4Empty.path }] }, checkItemId: 'c4' },
        ],
        dir,
        existingChecks,
      }),
    ).toEqual([
      { checkItemId: 'c1', evidenceCount: 1, previousRound: 2 },
      { checkItemId: 'c3', evidenceCount: 1, previousRound: 2 },
    ]);
  });

  it('compares only against the latest stored round so reverting to an earlier round artifact is allowed', () => {
    const r1File = writeAsset('c2-r1.png', Buffer.from('round-1'));
    const r2Hash = sha256(Buffer.from('round-2'));
    const existingChecks: ExistingAcceptanceCheckEvidence[] = [
      {
        evidence: [{ fileHash: r2Hash, fileId: 'f-r2', type: 'screenshot' }],
        id: 'c2',
        resultRound: 2,
        timeline: [
          {
            evidence: [{ fileHash: r1File.hash, fileId: 'f-r1', type: 'screenshot' }],
            roundIndex: 1,
          },
          { evidence: [{ fileHash: r2Hash, fileId: 'f-r2', type: 'screenshot' }], roundIndex: 2 },
        ],
      },
    ];

    expect(
      findUnchangedEvidenceChecks({
        cases: [{ case: { evidence: [{ path: r1File.path }] }, checkItemId: 'c2' }],
        dir,
        existingChecks,
      }),
    ).toEqual([]);
  });
});
