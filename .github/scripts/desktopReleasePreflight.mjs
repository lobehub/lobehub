import { isDeepStrictEqual } from 'node:util';

import { assertSha, validatePreflight } from './desktopReleaseSources.mjs';

export const preflightCheckName = 'Desktop source preflight';
export const preflightJobName = 'Preflight desktop sources';
const stageNames = [
  'Type check desktop sources',
  'Build desktop sources (darwin-arm64)',
  'Build desktop sources (darwin-x64)',
  'Build desktop sources (win32-x64)',
  'Build desktop sources (linux-x64)',
];
const workflowPath = '.github/workflows/desktop-release-request.yml';
const receiptMarker = /<!-- desktop-source-preflight ([\s\S]*?)-->/;

function sameSources(a, b) {
  return ['headSha', 'baseSha', 'treeSha'].every((key) => a[key] === b[key]);
}

export function createReleasePreflightStore({ api, readCloud, repository, resolvePrBase }) {
  async function pullRequest(number) {
    if (!Number.isSafeInteger(number) || number < 1)
      throw new Error('A release PR number is required');
    const pr = await api(`pulls/${number}`, { headers: { 'X-GitHub-Api-Version': '2022-11-28' } });
    if (pr.number !== number) throw new Error('Release PR number mismatch');
    return pr;
  }

  async function prSources(pr) {
    if (pr.base?.ref !== 'main' || pr.head?.repo?.full_name !== repository)
      throw new Error('Desktop preflight requires a same-repository PR targeting main');
    const headSha = assertSha(pr.head.sha, 'PR head');
    const baseSha = await resolvePrBase(pr);
    const testMergeSha = assertSha(pr.merge_commit_sha, 'PR merge preview');
    const merge = await api(`commits/${testMergeSha}`);
    if (
      merge.sha !== testMergeSha ||
      merge.parents?.[0]?.sha !== baseSha ||
      (!pr.merged && (merge.parents.length !== 2 || merge.parents[1].sha !== headSha))
    )
      throw new Error('PR merge preview is stale; update the PR and rerun Desktop preflight');
    return {
      headSha,
      baseSha,
      treeSha: assertSha(merge.commit?.tree?.sha, 'PR merge tree'),
      testMergeSha,
    };
  }

  async function packageWithoutVersion(ref) {
    const file = await api(`contents/package.json?ref=${ref}`);
    if (file.encoding !== 'base64') throw new Error('Invalid package.json source response');
    const pkg = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
    delete pkg.version;
    return pkg;
  }

  async function sameReleaseSources(base, target) {
    if (base === target) return true;
    const tree = async (ref) => {
      const commit = await api(`commits/${ref}`);
      const treeSha = assertSha(commit.commit?.tree?.sha, 'OSS source tree');
      const result = await api(`git/trees/${treeSha}`);
      if (result.truncated || !Array.isArray(result.tree))
        throw new Error('Incomplete OSS source tree');
      // Root subtree hashes cover every tracked descendant, including modes,
      // symlinks, dependencies, build configuration, docs and workflow tooling.
      return result.tree
        .map(({ path, mode, type, sha }) => ({
          path,
          mode,
          type,
          sha: path === 'package.json' && type === 'blob' && mode === '100644' ? null : sha,
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    };
    const [beforeTree, afterTree] = await Promise.all([tree(base), tree(target)]);
    if (!isDeepStrictEqual(beforeTree, afterTree)) return false;
    const [before, after] = await Promise.all([
      packageWithoutVersion(base),
      packageWithoutVersion(target),
    ]);
    return isDeepStrictEqual(before, after);
  }

  async function findCloudForOss(ossSha) {
    assertSha(ossSha, 'Release OSS');
    const sourceMatches = new Map();
    const snapshot = assertSha((await readCloud('commits/HEAD')).sha, 'Cloud search snapshot');
    const historyBySha = new Map();
    let next = snapshot;
    // Follow the captured tip's first-parent lineage, including Cloud-only fixes.
    // A merged feature branch's intermediate state is not a mainline candidate.
    for (let page = 1; page <= 10; page++) {
      const history = await readCloud(`commits?sha=${snapshot}&per_page=100&page=${page}`);
      if (!Array.isArray(history)) throw new Error('Invalid Cloud commit history');
      for (const commit of history)
        historyBySha.set(assertSha(commit.sha, 'Cloud history'), commit);
      while (next && historyBySha.has(next)) {
        const cloudSha = next;
        const commit = historyBySha.get(cloudSha);
        if (!Array.isArray(commit.parents)) throw new Error('Missing Cloud commit parents');
        next = commit.parents.length ? assertSha(commit.parents[0].sha, 'Cloud parent') : null;
        const link = await readCloud(`contents/lobehub?ref=${cloudSha}`);
        if (link.type !== 'submodule')
          throw new Error('Cloud lobehub path must be an OSS submodule');
        const linkedOss = assertSha(link.sha, 'Cloud OSS gitlink');
        if (!sourceMatches.has(linkedOss))
          sourceMatches.set(linkedOss, await sameReleaseSources(linkedOss, ossSha));
        if (sourceMatches.get(linkedOss)) return cloudSha;
      }
      if (!next || history.length < 100) break;
    }
    throw new Error(
      'No Cloud source match found in the first 1000 commits of the captured history; select cloudSha in the release PR intent and rerun preflight',
    );
  }

  function validRun(run, pair) {
    return (
      run.path?.split('@')[0] === workflowPath &&
      (['workflow_dispatch', 'pull_request_target'].includes(run.event) ||
        (run.event === 'pull_request' && run.head_sha === pair.headSha))
    );
  }

  function passedJob(job, runId, name = preflightJobName) {
    return (
      job.name === name &&
      String(job.run_id) === runId &&
      job.status === 'completed' &&
      job.conclusion === 'success'
    );
  }

  async function passedStages(runId, ids) {
    if (!Array.isArray(ids) || ids.length !== stageNames.length) return false;
    const jobs = await Promise.all(ids.map((id) => api(`actions/jobs/${id}`)));
    return jobs.every((job, index) => passedJob(job, runId, stageNames[index]));
  }

  async function recordPrPreflight(pr, pair, runId) {
    const current = await prSources(pr);
    if (pr.merged || pr.state !== 'open' || !sameSources(pair, current))
      throw new Error('PR sources changed during preflight; rerun against the current PR');
    assertSha(pair.cloudSha, 'Preflight Cloud');
    if (!/^\d+$/.test(runId)) throw new Error('A preflight workflow run is required');
    const run = await api(`actions/runs/${runId}`);
    if (String(run.id) !== runId || !validRun(run, pair))
      throw new Error('Untrusted preflight workflow run');
    const result = await api(`actions/runs/${runId}/jobs?per_page=100`);
    const candidate = result.jobs?.find((job) => job.name === preflightJobName);
    const job = candidate && (await api(`actions/jobs/${candidate.id}`));
    if (!job || !passedJob(job, runId))
      throw new Error('A successful Desktop preflight job is required');
    const stageJobIds = stageNames.map((name) => result.jobs.find((job) => job.name === name)?.id);
    if (stageJobIds.some((id) => !id) || !(await passedStages(runId, stageJobIds)))
      throw new Error('Every Desktop preflight stage must be successful');
    const receipt = {
      schemaVersion: 2,
      prNumber: pr.number,
      headSha: current.headSha,
      baseSha: current.baseSha,
      treeSha: current.treeSha,
      cloudSha: pair.cloudSha,
      runId,
      jobId: job.id,
      stageJobIds,
    };
    const check = await api('check-runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: preflightCheckName,
        head_sha: current.headSha,
        status: 'completed',
        conclusion: 'success',
        details_url: run.html_url,
        external_id: `desktop-source-preflight:${pr.number}:${runId}`,
        output: {
          title: 'Verified Desktop OSS/Cloud sources',
          summary: `OSS head: \`${current.headSha}\`\n\nCloud: \`${pair.cloudSha}\`\n\nMerge tree: \`${current.treeSha}\`\n\n<!-- desktop-source-preflight ${JSON.stringify(receipt)} -->`,
        },
      }),
    });
    return {
      cloudSha: pair.cloudSha,
      preflight: validatePreflight({ ...receipt, checkRunId: check.id }),
    };
  }

  async function approvedPrSources(pr, cloudSha, checkRunId) {
    const current = await prSources(pr);
    for (let page = 1; ; page++) {
      const result = await api(
        `commits/${current.headSha}/check-runs?check_name=${encodeURIComponent(preflightCheckName)}&filter=all&per_page=100&page=${page}`,
      );
      if (!Array.isArray(result.check_runs)) throw new Error('Invalid PR preflight check list');
      for (const check of result.check_runs) {
        if (checkRunId && check.id !== checkRunId) continue;
        if (
          check.name !== preflightCheckName ||
          check.app?.slug !== 'github-actions' ||
          check.status !== 'completed' ||
          check.conclusion !== 'success' ||
          check.head_sha !== current.headSha
        )
          continue;
        const match = check.output?.summary?.match(receiptMarker);
        if (!match) continue;
        const receipt = JSON.parse(match[1]);
        const preflight = validatePreflight({ ...receipt, checkRunId: check.id });
        if (
          receipt.schemaVersion !== 2 ||
          receipt.prNumber !== pr.number ||
          !sameSources(receipt, current) ||
          (cloudSha && receipt.cloudSha !== cloudSha)
        )
          continue;
        assertSha(receipt.cloudSha, 'Approved Cloud');
        const run = await api(`actions/runs/${preflight.runId}`);
        const job = await api(`actions/jobs/${preflight.jobId}`);
        if (
          String(run.id) !== preflight.runId ||
          !validRun(run, current) ||
          !passedJob(job, preflight.runId) ||
          !(await passedStages(preflight.runId, preflight.stageJobIds))
        )
          continue;
        return { cloudSha: receipt.cloudSha, preflight };
      }
      if (result.check_runs.length < 100) return null;
    }
  }

  return { pullRequest, prSources, findCloudForOss, recordPrPreflight, approvedPrSources };
}
