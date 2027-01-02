import { describe, expect, it } from 'vitest';

import { LOBE_DEFAULT_MODEL_LIST } from './index';

describe('isOfficial model cards', () => {
  const officialCards = LOBE_DEFAULT_MODEL_LIST.filter((card) => card.isOfficial);

  it('carry a list price, since callers use them to price usage', () => {
    expect(
      officialCards.filter((card) => !card.pricing).map((c) => `${c.providerId}/${c.id}`),
    ).toEqual([]);
  });

  it('mark at most one card per model id and type', () => {
    const keys = officialCards.map((card) => `${card.type}:${card.id}`);
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });

  it("mark Meta's own Muse cards, the only vendor-priced listing of these models", () => {
    const official = officialCards.map((card) => `${card.providerId}/${card.id}`);
    expect(official).toEqual(
      expect.arrayContaining(['meta/muse-wonder-1.0', 'meta/muse-spark-1.3']),
    );
  });

  it("mark TypeSafe's own Jev cards, the only vendor-priced listings of the decision models", () => {
    const jev = officialCards.filter(
      (card) => card.id === 'jev-1.16.0' || card.id === 'jev-1.14.0',
    );
    expect(jev.map((card) => `${card.providerId}/${card.id}/${card.type}`)).toEqual([
      'typesafe/jev-1.16.0/decision',
      'typesafe/jev-1.14.0/decision',
    ]);
  });

  it("mark fal's own hosted model cards as official prices", () => {
    const official = officialCards.map((card) => `${card.providerId}/${card.id}/${card.type}`);
    expect(official).toEqual(
      expect.arrayContaining([
        'fal/alibaba/qwen-image-3/image',
        'fal/bytedance/seedance-2.5/video',
        'fal/minimax/h3-max/video',
        'fal/fal-ai/minimax-music/v2.6/text2music',
        'fal/minimax/music-3/text2music',
      ]),
    );
  });

  it('mark official audio model cards with international USD TTS prices', () => {
    const official = officialCards.map((card) => `${card.providerId}/${card.id}/${card.type}`);
    expect(official).toEqual(
      expect.arrayContaining([
        'doubaospeech/seed-tts-2.0/tts',
        'google/gemini-3.5-transcribe/asr',
        'google/gemini-3.8-flash-tts/tts',
        'google/gemini-3.8-flash-lite-tts/tts',
        'google/gemini-2.5-flash-preview-tts/tts',
        'google/gemini-2.5-pro-preview-tts/tts',
        'minimax/speech-2.8-hd/tts',
        'minimax/speech-2.8-turbo/tts',
        'openai/tts-1/tts',
        'openai/tts-1-hd/tts',
        'openai/gpt-4o-mini-tts/tts',
      ]),
    );

    const speechHd = officialCards.find(
      (card) => card.providerId === 'minimax' && card.id === 'speech-2.8-hd',
    );
    const speechTurbo = officialCards.find(
      (card) => card.providerId === 'minimax' && card.id === 'speech-2.8-turbo',
    );
    const doubaoSpeech = officialCards.find(
      (card) => card.providerId === 'doubaospeech' && card.id === 'seed-tts-2.0',
    );
    expect(speechHd?.pricing).toEqual({
      currency: 'USD',
      units: [{ name: 'textInput', rate: 100, strategy: 'fixed', unit: 'millionCharacters' }],
    });
    expect(speechTurbo?.pricing).toEqual({
      currency: 'USD',
      units: [{ name: 'textInput', rate: 60, strategy: 'fixed', unit: 'millionCharacters' }],
    });
    expect(doubaoSpeech?.pricing).toEqual({
      currency: 'USD',
      units: [{ name: 'textInput', rate: 30, strategy: 'fixed', unit: 'millionCharacters' }],
    });
  });
});
