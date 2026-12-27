/**
 * Copies the tables of LobeHub that loop/rules embeds.
 *
 *   tsx loop/scripts/rules/export.cts <output directory>
 */
const { writeFileSync } = require('node:fs');
const path = require('node:path');
const { load, loadInternals } = require('./kit.cts');

const directory = process.argv[2];
const write = (name: string, value: unknown) => writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n');

write('blacklist.json', load('packages/agent-runtime/src/audit/defaultSecurityBlacklist.ts').DEFAULT_SECURITY_BLACKLIST);
const { CODE_ALIASES, ERROR_CODE_SPECS } = loadInternals('packages/model-runtime/src/errors/specs.ts', ['CODE_ALIASES', 'ERROR_CODE_SPECS']);
// The rows hold what a classified error is given, in that order.
write('error_codes.json', {
  aliases: CODE_ALIASES,
  specs: Object.fromEntries(Object.entries(ERROR_CODE_SPECS).map(([key, spec]: any) => {
    const { attribution, category, code, countAsFailure, httpStatus, isFallback = false, numericId, retryable, severity } = spec;
    if (code !== key) throw new Error(`${key} is listed as ${code}`);
    return [key, { attribution, category, countAsFailure, httpStatus, isFallback, numericId, retryable, severity }];
  })),
});

const QUOTA = ['CLI_CREDIT_LIMIT_PATTERNS', 'CLI_CREDIT_REMEDY_PATTERNS', 'CLI_QUOTA_ISO_RESET_PATTERN', 'CLI_QUOTA_RESET_PATTERNS', 'CLI_RATE_LIMIT_TYPE_PATTERNS', 'CLI_SERVER_THROTTLE_PATTERNS', 'CLI_USER_RATE_LIMIT_PATTERNS'];
const quota = loadInternals('packages/heterogeneous-agents/src/errors/cliQuota.ts', QUOTA);
const { CLI_FAILURE_TEXT } = loadInternals('packages/heterogeneous-agents/src/errors/cliFailureText.ts', ['CLI_FAILURE_TEXT']);
const { GUIDE_KINDS } = loadInternals('packages/heterogeneous-agents/src/errors/messageError.ts', ['GUIDE_KINDS']);
const cli = load('packages/heterogeneous-agents/src/config.ts');
const { formatHeteroErrorId, HETERO_ERROR_SPECS } = load('packages/heterogeneous-agents/src/errors/specs.ts');
const pattern = ({ flags, source }: RegExp) => {
  if (!/^i?m?$/.test(flags)) throw new Error(`agent/js has no flags ${flags}`);
  return { ignoreCase: flags.includes('i'), source: flags.includes('m') ? `(?m:${source})` : source };
};
const { formatErrorRef, getErrorCodeSpec, PLAN_GATE_PATTERN } = load('packages/model-runtime/src/errors/index.ts');
write('stored_error.json', {
  agents: [...cli.LOCAL_HETEROGENEOUS_AGENT_TYPES, ...cli.LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(({ type }: any) => type)],
  failures: CLI_FAILURE_TEXT.map(({ kind, patterns }: any) => ({ kind, patterns: patterns.map(pattern) })),
  guides: GUIDE_KINDS,
  // What the card of a failure the text told offers: how to sign in or to install.
  help: Object.fromEntries([['auth_required', cli.buildHeterogeneousAgentAuthRequiredError], ['cli_not_found', cli.buildHeterogeneousAgentCliNotFoundError]].map(([kind, build]: any) =>
    [kind, Object.fromEntries(cli.LOCAL_HETEROGENEOUS_AGENT_TYPES.map((agentType: string) => [agentType, build({ agentType })]))])),
  kinds: Object.fromEntries(Object.entries(HETERO_ERROR_SPECS).map(([kind, spec]: any) => {
    const { attribution, category, countAsFailure, guideCode, isFallback = false, numericId, retryable, severity } = spec;
    return [kind, { guideCode, spec: { attribution, category, countAsFailure, errorRef: formatHeteroErrorId(kind), isFallback, numericId, retryable, severity } }];
  })),
  quota: {
    credit: quota.CLI_CREDIT_LIMIT_PATTERNS.map(pattern),
    remedy: quota.CLI_CREDIT_REMEDY_PATTERNS.map(pattern),
    resetAt: pattern(quota.CLI_QUOTA_ISO_RESET_PATTERN),
    reset: quota.CLI_QUOTA_RESET_PATTERNS.map(pattern),
    throttle: quota.CLI_SERVER_THROTTLE_PATTERNS.map(pattern),
    user: quota.CLI_USER_RATE_LIMIT_PATTERNS.map(pattern),
    windows: quota.CLI_RATE_LIMIT_TYPE_PATTERNS.map(([re, name]: any) => ({ name, ...pattern(re) })),
  },
  refusals: {
    planGate: pattern(PLAN_GATE_PATTERN),
    refs: Object.fromEntries(['OnboardingRequired', 'PlanModelNotIncluded', 'UsageSecurityBlocked'].map((code) => {
      if (getErrorCodeSpec(code)?.code !== code) throw new Error(`${code} is not listed`);
      return [code, formatErrorRef(code)];
    })),
  },
});
const prompts = loadInternals('packages/prompts/src/prompts/compressContext/index.ts', ['SNAPSHOT_OPENING', 'TRANSCRIPT_TAGS_RULE', 'firstCompressionInstruction', 'keptRecentHistoryInstruction', 'updateInstruction']);
write('compression.json', {
  first: prompts.firstCompressionInstruction,
  kept: prompts.keptRecentHistoryInstruction,
  opening: prompts.SNAPSHOT_OPENING,
  system: load('packages/prompts/src/prompts/compressContext/index.ts').compressContextSystemPrompt,
  tags: prompts.TRANSCRIPT_TAGS_RULE,
  update: prompts.updateInstruction,
});
process.exit(0);
