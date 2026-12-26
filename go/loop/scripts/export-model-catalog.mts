/**
 * Writes the model facts loop/provider needs, in the order loadModels()
 * returns them.
 *
 *   tsx loop/scripts/export-model-catalog.mts > loop/provider/catalog.json
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = path.resolve(import.meta.dirname, '../../../packages/model-bank/src/aiModels/index.ts');
const { loadModels } = await import(pathToFileURL(file).href);
const models = await loadModels();
process.stdout.write(
  '[\n' +
    models
      .map((m: any) =>
        JSON.stringify({
          providerId: m.providerId,
          id: m.id,
          maxOutput: m.maxOutput,
          contextWindowTokens: m.contextWindowTokens,
          pricing: m.pricing,
        }),
      )
      .join(',\n') +
    '\n]\n',
);
