'use client';

import { defineFixtures, single, variants } from './_helpers';

const parameters = {
  aspectRatio: { default: '16:9', enum: ['16:9', '9:16', '1:1'] },
  duration: { default: 5, max: 10, min: 3 },
  generateAudio: { default: true },
  prompt: { default: '', description: 'What happens in the video.' },
};

export default defineFixtures({
  identifier: 'builtin-video-generation',
  fixtures: {
    generateVideo: variants([
      {
        args: { model: 'seedance-2', prompt: 'A paper boat crosses a puddle', provider: 'lobehub' },
        label: 'Failed',
        pluginState: {
          generation: {
            asyncTaskId: 'task-1',
            error: { body: { detail: 'The prompt was refused.' }, name: 'ServerError' },
            generationId: 'generation-1',
            status: 'error',
          },
          generationTopicId: 'topic-1',
          model: 'seedance-2',
          prompt: 'A paper boat crosses a puddle',
          provider: 'lobehub',
        },
      },
    ]),
    getVideoModelParameters: single({
      args: { model: 'seedance-2', provider: 'lobehub' },
      pluginState: {
        avgLatencyMs: 92_000,
        displayName: 'Seedance 2',
        model: 'seedance-2',
        parameters,
        provider: 'lobehub',
      },
    }),
    listVideoModels: single({
      pluginState: {
        providers: [
          {
            id: 'lobehub',
            models: [
              {
                avgLatencyMs: 92_000,
                description: 'Short clips with sound from a prompt or a first frame.',
                displayName: 'Seedance 2',
                id: 'seedance-2',
                parameters,
              },
              { avgLatencyMs: 140_000, displayName: 'Veo 3.1', id: 'veo-3.1' },
            ],
            name: 'LobeHub',
          },
        ],
        totalModels: 2,
      },
    }),
  },
});
