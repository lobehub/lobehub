import { describe, expect, it } from 'vitest';

import {
  AiModelReasoningEffortSettingsSchema,
  ReasoningEffortLevelSchema,
  resolveReasoningEffortLevel,
  resolveReasoningEffortSettings,
} from './reasoningEffort';

describe('AiModelReasoningEffortSettingsSchema', () => {
  it('accepts a control without a default', () => {
    expect(
      AiModelReasoningEffortSettingsSchema.safeParse({ levels: ['low', 'high'] }).success,
    ).toBe(true);
  });

  // The middle-level fallback reads the list as given, so `['high', 'low']`
  // would resolve to `low`.
  it.each([[['high', 'low']], [['low', 'low', 'high']]])('rejects levels %j', (levels) => {
    expect(AiModelReasoningEffortSettingsSchema.safeParse({ levels }).success).toBe(false);
  });
});

// `no_think` was a level before it became Hunyuan's wire value for `none`:
// saved settings, saved picks and released clients still carry it.
describe('saved no_think levels', () => {
  it('reads them as none', () => {
    const settings = resolveReasoningEffortSettings({
      default: 'no_think',
      levels: ['no_think', 'low', 'high'],
    } as any);
    expect(settings).toEqual({ default: 'none', levels: ['none', 'low', 'high'] });
    expect(resolveReasoningEffortLevel(settings!, 'no_think' as any)).toBe('none');
  });

  it('accepts them on write and stores none', () => {
    expect(ReasoningEffortLevelSchema.parse('no_think')).toBe('none');
    expect(
      AiModelReasoningEffortSettingsSchema.parse({
        default: 'no_think',
        levels: ['none', 'no_think', 'high'],
      }),
    ).toEqual({ default: 'none', levels: ['none', 'high'] });
  });

  it('takes a same-model no_think default as none', () => {
    expect(
      resolveReasoningEffortSettings({ levels: ['none', 'low', 'high'] }, [
        { default: 'no_think', levels: ['no_think', 'high'] } as any,
      ])?.default,
    ).toBe('none');
  });
});

describe('resolveReasoningEffortSettings', () => {
  it('keeps the declared default', () => {
    expect(
      resolveReasoningEffortSettings({ default: 'low', levels: ['low', 'high'] }, [
        { default: 'high', levels: ['low', 'high'] },
      ]),
    ).toEqual({ default: 'low', levels: ['low', 'high'] });
  });

  it('takes an undeclared default from the same model under another provider', () => {
    expect(
      resolveReasoningEffortSettings({ levels: ['low', 'medium', 'high', 'max'] }, [
        { levels: ['low', 'high'] },
        { default: 'high', levels: ['low', 'medium', 'high', 'max'] },
      ])?.default,
    ).toBe('high');
  });

  it('skips a same-model default this control does not offer', () => {
    expect(
      resolveReasoningEffortSettings({ levels: ['low', 'medium', 'high'] }, [
        { default: 'max', levels: ['low', 'high', 'max'] },
      ])?.default,
    ).toBe('medium');
  });

  it('falls back to the upper middle level', () => {
    expect(resolveReasoningEffortSettings({ levels: ['high', 'max'] })?.default).toBe('max');
  });

  it('borrows the same model’s control when the own card has none', () => {
    expect(
      resolveReasoningEffortSettings(undefined, [
        undefined,
        { default: 'low', levels: ['low', 'high'] },
      ]),
    ).toEqual({ default: 'low', levels: ['low', 'high'] });
  });

  it('returns undefined when no card declares a control', () => {
    expect(resolveReasoningEffortSettings(undefined, [undefined])).toBeUndefined();
  });

  // A hand-written model row can carry the control without its levels.
  it('returns undefined when the declared control has no levels', () => {
    expect(resolveReasoningEffortSettings({ controlsThinking: true } as any)).toBeUndefined();
  });
});

describe('resolveReasoningEffortLevel', () => {
  it('uses the pick when offered, else the resolved default', () => {
    const settings = { default: 'high', levels: ['low', 'high'] } as const;
    expect(resolveReasoningEffortLevel({ ...settings, levels: [...settings.levels] }, 'low')).toBe(
      'low',
    );
    expect(
      resolveReasoningEffortLevel({ ...settings, levels: [...settings.levels] }, 'medium'),
    ).toBe('high');
  });
});
