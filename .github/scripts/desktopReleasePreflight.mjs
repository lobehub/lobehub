import { isDeepStrictEqual } from 'node:util';

import { assertSha, validatePreflight } from './desktopReleaseSources.mjs';

export const preflightCheckName = 'Desktop source preflight';
export const preflightJobName = 'Preflight desktop sources';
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

  async function sameProduct(base, target) {
    if (base === target) return true;
    const comparison = await api(`compare/${base}...${target}`);
    if (
      !['ahead', 'identical'].includes(comparison.status) ||
      !Number.isSafeInteger(comparison.total_commits) ||
      comparison.total_commits > 250 ||
      !Array.isArray(comparison.files) ||
      comparison.files.length >= 300
    )
      return false;
    if (
      comparison.files.some(
        ({ filename }) =>
          filename !== 'package.json' &&
          !/^(?:\.github\/|\.agents\/|docs\/|scripts\/(?:releaseWorkflow|hotfixWorkflow)\/|(?:AGENTS|CLAUDE|DESIGN)\.md$)/.test(
            filename,
          ),
      )
    )
      return false;
    if (comparison.files.some(({ filename }) => filename === 'package.json')) {
      const [before, after] = await Promise.all([
        packageWithoutVersion(base),
        packageWithoutVersion(target),
      ]);
      return isDeepStrictEqual(before, after);
    }
    return true;
  }

  async function findCloudForOss(ossSha) {
    assertSha(ossSha, 'Release OSS');
    const compatibility = new Map();
    // A gitlink update records an intentional OSS/Cloud pairing. Later Cloud-only
    // commits may already require the next OSS change, so do not select Cloud HEAD.
    for (let page = 1; page <= 2; page++) {
      const history = await readCloud(`commits?path=lobehub&per_page=50&page=${page}`);
      if (!Array.isArray(history)) throw new Error('Invalid Cloud gitlink history');
      for (const commit of history) {
        const cloudSha = assertSha(commit.sha, 'Cloud candidate');
        const link = await readCloud(`contents/lobehub?ref=${cloudSha}`);
        if (link.type !== 'submodule')
          throw new Error('Cloud lobehub path must be an OSS submodule');
        const linkedOss = assertSha(link.sha, 'Cloud OSS gitlink');
        if (!compatibility.has(linkedOss))
          compatibility.set(linkedOss, await sameProduct(linkedOss, ossSha));
        if (compatibility.get(linkedOss)) return cloudSha;
      }
      if (history.length < 50) break;
    }
    throw new Error(
      'No compatible Cloud gitlink found in the last 100 updates; select cloudSha in the release PR intent and rerun preflight',
    );
  }

  function validRun(run, pair) {
    return (
      run.path?.split('@')[0] === workflowPath &&
      (['workflow_dispatch', 'pull_request_target'].includes(run.event) ||
        (run.event === 'pull_request' && run.head_sha === pair.headSha))
    );
  }

  function passedJob(job, runId) {
    return (
      job.name === preflightJobName &&
      String(job.run_id) === runId &&
      job.status === 'completed' &&
      job.conclusion === 'success'
    );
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
    const receipt = {
      schemaVersion: 1,
      prNumber: pr.number,
      headSha: current.headSha,
      baseSha: current.baseSha,
      treeSha: current.treeSha,
      cloudSha: pair.cloudSha,
      runId,
      jobId: job.id,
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
          receipt.schemaVersion !== 1 ||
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
          !passedJob(job, preflight.runId)
        )
          continue;
        return { cloudSha: receipt.cloudSha, preflight };
      }
      if (result.check_runs.length < 100) return null;
    }
  }

  return { pullRequest, prSources, findCloudForOss, recordPrPreflight, approvedPrSources };
}
