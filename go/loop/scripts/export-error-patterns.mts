/**
 * Writes the table LobeHub classifies upstream error messages with, and the
 * error types it knows.
 *
 *   tsx loop/scripts/export-error-patterns.mts > loop/provider/error_patterns.json
 */
import path from 'node:path';
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../../..');
const { ERROR_PATTERNS } = load(path.join(root, 'packages/model-runtime/src/errors/patterns.ts'));
const { AgentRuntimeErrorType, ChatErrorType } = load(path.join(root, 'packages/types/src/index.ts'));

const patterns = ERROR_PATTERNS.map(({ code, errorType, match, provider }: any) => {
  const row: any = { code };
  if (errorType) row.errorType = errorType;
  if (provider) row.provider = [provider].flat();
  if (match.kind === 'substring') {
    row.text = match.value;
    if (match.caseInsensitive) row.anyCase = true;
  } else {
    // agent/js reads these the same way; anything else needs a second look.
    if (!/^[\w `.+*?:()[\]|!^\\-]*$/.test(match.value.source) || !/^[is]*$/.test(match.value.flags))
      throw new Error(`check that Go reads ${match.value} the same way`);
    row.regex = match.value.dotAll ? `(?s:${match.value.source})` : match.value.source;
    if (match.value.ignoreCase) row.anyCase = true;
  }
  return row;
});
const codes = [...new Set([...Object.values(AgentRuntimeErrorType), ...Object.values(ChatErrorType).map(String)])];
process.stdout.write(
  `{"codes":${JSON.stringify(codes)},\n"patterns":[\n${patterns.map((p: any) => JSON.stringify(p)).join(',\n')}\n]}\n`,
);
