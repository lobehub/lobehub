import type { AgentSkillFile } from './types';

/** Path of the self-update ledger every skill package carries. */
export const LEARNING_LOG_PATH = 'learnings/LOG.md';

/** The section every SKILL.md body ends with, so a later run knows where to write. */
export const SELF_UPDATE_HEADING = '## Self-update';

/** Whether a SKILL.md body already carries its self-update section. */
export const hasSelfUpdateSection = (body: string) =>
  new RegExp(`^${SELF_UPDATE_HEADING}\\s*$`, 'm').test(body);

/**
 * The ledger seeded into a skill that did not bring one: the entry fields and
 * the layer ladder, so a later run has a place to write what it learned instead
 * of adding one more rule to the body.
 */
export const LEARNING_LOG_TEMPLATE = `# learnings — this skill's update ledger

> The same problem twice means the instructions are missing something. Write the
> correction here, then push it as far up the layer ladder as it can actually go.

## When to write an entry

- The user corrects an output this skill produced — source: user-correction.
- A review of a run finds the same class of problem again — source: review.
- A scan of the skill's artifacts finds the same drift in two or more places — source: system-scan.

Do not record one-off business facts, or taste the user never asked to keep.

## Entry format

    id: LRN-YYYYMMDD-NN
    status: open | landed | rejected
    symptom: what went wrong in one line — the observed problem, not the cause
    source: user-correction | review | system-scan
    occurrences: 1, plus one each time the same symptom recurs
    layer: structure | lint | rule | style
    layer_reason: why this layer, and why not a stronger one
    artifacts: what changed — rule ids, file paths
    verification: how a later run confirms it — a script path or a reference to re-read

## Layer ladder

structure (make the mistake impossible) > lint (a script decides, every run) >
rule (judgement, but the criterion is writable) > style (human review only).

A symptom that occurs twice has to move up a layer; an entry that stays at style
has to say why no check can decide it.

## After writing

Rewrite the rule the entry belongs to instead of appending another rule. Rule
count should flatten while examples grow; a rule count that keeps climbing means
the skill is collecting cases instead of learning a judgement.
`;

/**
 * Adds the ledger to the files of a skill being created, unless the caller
 * already wrote one, so every skill starts with somewhere to record a change.
 */
export const withLearningLog = (files: AgentSkillFile[] = []): AgentSkillFile[] =>
  files.some((file) => file.path === LEARNING_LOG_PATH)
    ? files
    : [...files, { content: LEARNING_LOG_TEMPLATE, path: LEARNING_LOG_PATH }];
