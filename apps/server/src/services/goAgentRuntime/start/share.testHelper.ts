import { beforeEach } from 'vitest';

/**
 * `AGENT_RUNTIME_INTEROP_SHARE=2/6` runs every sixth test of a file, from the second one on: with a
 * worker process and a database for each, several shares run at the same time. Vitest itself only
 * splits by file.
 */
const [share, shares] = (process.env.AGENT_RUNTIME_INTEROP_SHARE ?? '1/1').split('/').map(Number);
if (!(share >= 1 && share <= shares))
  throw new Error('AGENT_RUNTIME_INTEROP_SHARE has to be like 2/6');

export const runShare = () => {
  let index = 0;
  beforeEach(({ skip }) => {
    if (index++ % shares !== share - 1) skip('in another share');
  });
};
