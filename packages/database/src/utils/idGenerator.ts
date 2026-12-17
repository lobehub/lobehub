// generate('1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ', 16); //=> "4f90d13a42"
import { customAlphabet } from 'nanoid/non-secure';
import { generate } from 'random-words';

const ID_ALPHABET = '1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const createNanoId = (size = 8) => customAlphabet(ID_ALPHABET, size);

/**
 * Largest multiple of the alphabet size that fits in a byte (62 * 4 = 248).
 * Bytes at or above it are dropped so `byte % 62` stays uniform.
 */
const SECURE_BYTE_LIMIT = Math.floor(256 / ID_ALPHABET.length) * ID_ALPHABET.length;

/**
 * Same alphabet as `createNanoId`, but drawn from the platform CSPRNG
 * (`crypto.getRandomValues`) with rejection sampling, so the output is
 * unpredictable and unbiased. Use it for ids that double as access secrets.
 */
export const createSecureNanoId = (size: number) => () => {
  let id = '';

  while (id.length < size) {
    // ~3% of bytes are rejected; over-draw a little so one call almost always suffices.
    // `getRandomValues` caps a single call at 65536 bytes.
    const want = Math.min(Math.ceil((size - id.length) * 1.1) + 1, 65_536);
    const bytes = crypto.getRandomValues(new Uint8Array(want));

    for (const byte of bytes) {
      if (byte >= SECURE_BYTE_LIMIT) continue;
      id += ID_ALPHABET[byte % ID_ALPHABET.length];
      if (id.length === size) break;
    }
  }

  return id;
};

const prefixes = {
  connectorLinks: 'lnk',
  agentCronJobs: 'cron',
  agentSkills: 'skl',
  agentHistoryJobs: 'ahj',
  briefs: 'brf',
  taskComments: 'cmt',
  tasks: 'task',
  agents: 'agt',
  artboardGroups: 'abg',
  artboardPages: 'abp',
  artboards: 'art',
  budget: 'bgt',
  channelThreads: 'cht',
  channels: 'chn',
  chatGroups: 'cg',
  customEmojis: 'emj',
  documents: 'docs',
  emojiPacks: 'epk',
  evalBenchmarks: 'evb',
  evalDatasets: 'ds',
  evalExperiments: 'exp',
  evalRuns: 'run',
  evalTestCases: 'case',
  expertiseDomains: 'epd',
  files: 'file',
  collections: 'col',
  generationBatches: 'gb',
  generationTopics: 'gt',
  generations: 'gen',
  goals: 'goal',
  knowledgeBases: 'kb',
  liveSurfaceRuns: 'lsr',
  liveSurfaces: 'ls',
  memory: 'mem',
  messageGroups: 'mg',
  messages: 'msg',
  metrics: 'mtr',
  plugins: 'plg',
  projects: 'prj',
  projectSites: 'psite',
  scmChangeRequests: 'scr',
  sessionGroups: 'sg',
  sessions: 'ssn',
  threads: 'thd',
  topicComments: 'tcm',
  topics: 'tpc',
  user: 'user',
  workspaceAuditLogs: 'wal',
  workspaceInvitations: 'wsi',
  workspaces: 'ws',
  works: 'wk',
} as const;

/**
 * Namespaces whose ids act as bearer secrets, mapped to the minimum length of
 * the random part.
 *
 * Files: the `/f/:id` proxy serves a file to anyone holding its id (the link
 * is embedded in `<img>` tags, download links and content sent to models), so
 * the id must not be guessable or enumerable. 24 chars over a 62-char alphabet
 * is ~143 bits of CSPRNG entropy. Existing shorter ids are looked up verbatim,
 * so links issued before this keep working.
 */
const SECURE_ID_MIN_SIZES: Partial<Record<keyof typeof prefixes, number>> = {
  files: 24,
};

export const idGenerator = (namespace: keyof typeof prefixes, size?: number) => {
  const prefix = prefixes[namespace];

  if (!prefix) throw new Error(`Invalid namespace: ${namespace}, please check your code.`);

  const secureMinSize = SECURE_ID_MIN_SIZES[namespace];
  if (secureMinSize !== undefined) {
    return `${prefix}_${createSecureNanoId(Math.max(size ?? secureMinSize, secureMinSize))()}`;
  }

  return `${prefix}_${createNanoId(size ?? 12)()}`;
};
/**
 * Share-link ids act as bearer tokens in public URLs, so unlike internal ids
 * they must come from the platform CSPRNG and carry enough entropy to resist
 * enumeration. 16 random bytes encode to 22 base64url chars (128 bits).
 *
 * Stored ids are looked up verbatim, so links issued before this change with
 * shorter non-secure ids keep working — this only hardens newly issued shares.
 */
export const generateShareToken = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');

export const randomSlug = (count = 2) => (generate(count) as string[]).join('-');

export const inboxSessionId = (userId: string) => `ssn_inbox_${userId}`;
