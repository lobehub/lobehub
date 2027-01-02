import { migrateModelSettings, UpdateAiModelSchema } from 'model-bank';
import { describe, expect, it } from 'vitest';

import {
  pickModelConfigChanges,
  pickModelConfigFormValues,
  pickThinkingHistoryChanges,
} from '../utils';

// Shape of a merged model list item used as the form's initial values: a custom model row
// whose `config` column is NULL, plus builtin-only settings.
const formValues = {
  abilities: { functionCall: true, vision: false },
  config: null,
  contextWindowTokens: 128_000,
  displayName: 'My Model',
  enabled: true,
  id: 'my-model',
  settings: { extendParams: ['enableReasoning'], searchImpl: 'params' },
  source: 'custom',
  type: 'chat',
};

describe('pickModelConfigFormValues', () => {
  it('produces a payload accepted by UpdateAiModelSchema when config is null', () => {
    // The raw form values are what base-ui getValues() returns and the server rejects
    expect(UpdateAiModelSchema.safeParse(formValues).success).toBe(false);

    const payload = pickModelConfigFormValues(formValues);

    expect(UpdateAiModelSchema.safeParse(payload).success).toBe(true);
    expect(payload.config).toBeUndefined();
  });

  it('keeps only the fields rendered by the form', () => {
    expect(pickModelConfigFormValues(formValues)).toEqual({
      abilities: {
        functionCall: true,
        imageOutput: undefined,
        reasoning: undefined,
        search: undefined,
        video: undefined,
        vision: false,
      },
      config: undefined,
      contextWindowTokens: 128_000,
      displayName: 'My Model',
      settings: { extendParams: ['enableReasoning'] },
      type: 'chat',
    });
  });

  it('submits the deployment name only when the field is shown', () => {
    const values = { ...formValues, config: { chatConfig: {}, deploymentName: 'gpt-4o-prod' } };

    expect(pickModelConfigFormValues(values, { showDeployName: true }).config).toEqual({
      deploymentName: 'gpt-4o-prod',
    });
    expect(pickModelConfigFormValues(values).config).toBeUndefined();
  });

  it('accepts a null deployment config when the field is shown', () => {
    const payload = pickModelConfigFormValues(formValues, { showDeployName: true });

    expect(UpdateAiModelSchema.safeParse(payload).success).toBe(true);
  });

  it.each(['5m', '1h'])(
    'serializes a %s prompt cache duration with a custom model',
    (contextCachingTTL) => {
      const settings = { ...formValues.settings, contextCachingTTL };
      const values = { ...formValues, id: 'claude-opus-4-6', settings };
      const payload = pickModelConfigFormValues(values);

      expect(UpdateAiModelSchema.parse(payload).settings).toEqual({
        contextCachingTTL,
        extendParams: ['enableReasoning'],
      });
      expect(
        pickModelConfigFormValues({ ...values, type: 'tts' }).settings?.contextCachingTTL,
      ).toBeUndefined();
    },
  );

  it('submits the TTS default voice and drops an empty one', () => {
    const ttsValues = {
      ...formValues,
      settings: { ttsVoice: 'Kore' },
      type: 'tts',
    };

    const payload = pickModelConfigFormValues(ttsValues);
    expect(payload.settings?.ttsVoice).toBe('Kore');
    expect(UpdateAiModelSchema.safeParse(payload).success).toBe(true);

    expect(
      pickModelConfigFormValues({ ...ttsValues, settings: { ttsVoice: '  ' } }).settings?.ttsVoice,
    ).toBeUndefined();
    expect(
      pickModelConfigFormValues({ ...ttsValues, settings: { ttsVoice: ' my voice ' } }).settings
        ?.ttsVoice,
    ).toBe('my voice');
  });

  it('drops the TTS default voice once the model is no longer a TTS model', () => {
    expect(
      pickModelConfigFormValues({ ...formValues, settings: { ttsVoice: 'Kore' }, type: 'chat' })
        .settings?.ttsVoice,
    ).toBeUndefined();
  });

  describe('settings.reasoningEffort', () => {
    const spec = {
      default: 'medium' as const,
      levels: ['low' as const, 'medium' as const, 'high' as const],
    };

    it('saves the spec of a custom model', () => {
      const values = { ...formValues, settings: { reasoningEffort: spec } };
      expect(pickModelConfigFormValues(values, { cardReasoningEffort: spec }).settings).toEqual({
        reasoningEffort: spec,
      });
    });

    it('does not pin an unchanged card spec onto a builtin model row', () => {
      const values = { ...formValues, settings: { reasoningEffort: spec }, source: 'builtin' };
      expect(
        pickModelConfigFormValues(values, { cardReasoningEffort: spec }).settings?.reasoningEffort,
      ).toBeUndefined();
    });

    it('keeps an earlier saved override when the builtin model is saved again', () => {
      // Regression: comparing against the merged value the form opened with made a
      // saved override look unchanged, so editing only the display name wiped it
      const override = { ...spec, default: 'low' as const };
      const values = {
        ...formValues,
        displayName: 'Renamed',
        settings: { reasoningEffort: override },
        source: 'builtin',
      };
      expect(
        pickModelConfigFormValues(values, { cardReasoningEffort: spec }).settings?.reasoningEffort,
      ).toEqual(override);
    });

    it('saves a builtin model spec the user changed', () => {
      const changed = { ...spec, default: 'high' as const };
      const values = { ...formValues, settings: { reasoningEffort: changed }, source: 'builtin' };
      expect(
        pickModelConfigFormValues(values, { cardReasoningEffort: spec }).settings?.reasoningEffort,
      ).toEqual(changed);
    });
  });
});

describe('pickModelConfigChanges', () => {
  it('combines a duration with another edited field without copying the rest of the card', () => {
    const previous = pickModelConfigFormValues(formValues);
    const next = pickModelConfigFormValues({
      ...formValues,
      displayName: 'Renamed',
      settings: {
        ...formValues.settings,
        contextCachingTTL: '1h',
        reasoningEffort: { levels: ['high'] },
      },
    });
    expect(pickModelConfigChanges(previous, next)).toStrictEqual({
      displayName: 'Renamed',
      editedSettings: ['contextCachingTTL', 'extendParams', 'reasoningEffort'],
      settings: {
        contextCachingTTL: '1h',
        extendParams: ['enableReasoning'],
        reasoningEffort: { levels: ['high'] },
        ttsVoice: undefined,
      },
      type: 'chat',
    });
  });

  it('writes both halves of a migrated effort when adding an extension or clearing the effort', () => {
    const settings = migrateModelSettings(
      { extendParams: ['gpt5ReasoningEffort'], searchImpl: 'tool' },
      { cardDeclaresEffort: false },
    );
    const pick = (edits: object) =>
      pickModelConfigFormValues({ ...formValues, settings: { ...settings, ...edits } });
    const previous = pick({});
    const added = pickModelConfigChanges(previous, pick({ extendParams: ['urlContext'] }));
    const cleared = pickModelConfigChanges(previous, pick({ reasoningEffort: undefined }));

    expect(added?.editedSettings).toEqual(['extendParams', 'reasoningEffort']);
    expect(added?.settings).toEqual({
      extendParams: ['urlContext'],
      reasoningEffort: { levels: ['minimal', 'low', 'medium', 'high'] },
    });
    expect(cleared?.editedSettings).toEqual(['extendParams', 'reasoningEffort']);
    expect(JSON.stringify(cleared?.settings)).toBe('{}');
  });

  it('preserves the model type on a first voice edit and skips an unchanged form', () => {
    const before = pickModelConfigFormValues({ ...formValues, type: 'tts' });
    expect(pickModelConfigChanges(before, before)).toBeUndefined();
    const after = { ...before, settings: { ...before.settings, ttsVoice: 'Kore' } };
    expect(pickModelConfigChanges(before, after)).toStrictEqual({
      editedSettings: ['ttsVoice'],
      settings: { ...before.settings, ttsVoice: 'Kore' },
      type: 'tts',
    });
  });
});

describe('pickThinkingHistoryChanges', () => {
  const target = { model: 'my-model', provider: 'my-relay' };
  const thinking = { abilities: { reasoning: true }, type: 'chat' };

  it.each([true, false])('returns a changed value of %s', (preserveThinking) => {
    expect(pickThinkingHistoryChanges({ ...thinking, preserveThinking }, target)).toEqual({
      preserveThinking,
    });
  });

  it('returns the choice on mismatched thinking only for Claude models that check it', () => {
    const values = { ...thinking, dropMismatchedThinking: false };
    expect(pickThinkingHistoryChanges(values, { ...target, model: 'claude-opus-5-6' })).toEqual({
      dropMismatchedThinking: false,
    });
    expect(pickThinkingHistoryChanges(values, target)).toBeUndefined();
  });

  it('returns nothing when the choice was not touched', () => {
    expect(pickThinkingHistoryChanges(thinking, target)).toBeUndefined();
  });

  it('returns nothing once the model was edited to have no thinking', () => {
    const values = { ...thinking, abilities: { reasoning: false }, preserveThinking: true };
    expect(pickThinkingHistoryChanges(values, target)).toBeUndefined();
  });

  it('stays out of the shared model row', () => {
    expect(
      JSON.stringify(pickModelConfigFormValues({ ...formValues, preserveThinking: true })),
    ).not.toContain('"preserveThinking":');
  });
});
