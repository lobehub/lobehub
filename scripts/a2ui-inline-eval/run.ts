import { execFile } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SOURCES = [
  'packages/builtin-tool-activator/src/systemRole.ts',
  'packages/builtin-skills/src/artifacts/manifest.ts',
  'packages/prompts/src/prompts/inlineVisuals/index.ts',
  'packages/prompts/src/prompts/inlineVisuals/catalogIndex.ts',
];

const { values } = parseArgs({
  options: {
    cases: { type: 'string' },
    concurrency: { default: '6', type: 'string' },
    models: {
      default: 'gemini-3.8-flash,claude-haiku-5-5,claude-sonnet-5-5,gpt-6-luna',
      type: 'string',
    },
    out: { default: path.join(ROOT, 'node_modules/.cache/a2ui-inline-eval'), type: 'string' },
    rev: { default: 'WORKTREE', type: 'string' },
    samples: { default: '2', type: 'string' },
  },
});

interface ExecResult {
  exitCode: number;
  stderr: string;
  stdout: string;
}

// Node APIs instead of Bun's, so the script type-checks without Bun's types and still runs under bun.
const exec = (file: string, args: string[]) =>
  new Promise<ExecResult>((resolve) => {
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({ exitCode, stderr, stdout });
    });
  });

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

interface Case {
  id: string;
  kind: string;
  prompt: string;
}

const loadSources = async (rev: string) => {
  if (rev === 'WORKTREE') return ROOT;
  const dir = path.join(values.out!, `src-${rev}`);
  for (const source of SOURCES) {
    const shown = await exec('git', ['-C', ROOT, 'show', `${rev}:${source}`]);
    if (shown.exitCode !== 0) continue;
    await mkdir(path.dirname(path.join(dir, source)), { recursive: true });
    await writeFile(path.join(dir, source), shown.stdout);
  }
  return dir;
};

const buildSystem = async (root: string) => {
  const activator = await import(path.join(root, SOURCES[0]));
  const artifacts = await import(path.join(root, SOURCES[1]));
  const inline = await import(path.join(root, SOURCES[2]));
  return [
    activator.getSystemPrompt({ withSkills: true }),
    `<available_skills>\n- artifacts: ${artifacts.ArtifactsManifest.description}\n</available_skills>`,
    `<available_tools>\n- lobe-a2ui: draw an A2UI card\n</available_tools>`,
    inline.inlineVisualsPrompt,
  ].join('\n\n');
};

const textOf = (raw: string) => {
  try {
    const json = JSON.parse(raw);
    const content = json.content ?? json.choices?.[0]?.message?.content ?? json.text;
    if (typeof content === 'string') return content;
    if (Array.isArray(content))
      return content
        .filter((part: any) => part.type === 'text')
        .map((part: any) => part.text)
        .join('');
    return raw;
  } catch {
    return raw;
  }
};

const run = async () => {
  const all: Case[] = JSON.parse(
    await readFile(path.join(import.meta.dirname, 'cases.json'), 'utf8'),
  );
  const only = values.cases?.split(',');
  const cases = only ? all.filter((item) => only.includes(item.id)) : all;
  const system = await buildSystem(await loadSources(values.rev!));
  const target = path.join(values.out!, values.rev!);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'system.md'), system);

  const jobs = values
    .models!.split(',')
    .flatMap((model) =>
      cases.flatMap((item) =>
        Array.from({ length: Number(values.samples) }, (_, sample) => ({ item, model, sample })),
      ),
    );

  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { item, model, sample } = jobs[next++]!;
      const file = path.join(target, `${model}__${item.id}__${sample}.md`);
      if (await exists(file)) continue;
      const started = Date.now();
      const result = await exec('bun', [
        path.join(ROOT, 'apps/cli/src/index.ts'),
        'generate',
        'text',
        item.prompt,
        '-m',
        `lobehub/${model}`,
        '-s',
        system,
        '--json',
      ]);
      if (result.exitCode !== 0) {
        console.error(`✗ ${model} ${item.id}#${sample}: ${result.stderr.slice(0, 200)}`);
        continue;
      }
      await writeFile(file, textOf(result.stdout));
      console.log(`✓ ${model} ${item.id}#${sample} ${Math.round((Date.now() - started) / 1000)}s`);
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
};

await run();
