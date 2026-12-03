import { createGithubStore } from './desktopReleaseGithub.mjs';
import {
  fixtureCloud,
  fixtureNextCloud,
  fixtureNextOss,
  fixtureOss,
  startGithubFixture,
} from './desktopReleaseTestUtils.mjs';

export const previewSha = '2222222222222222222222222222222222222222';
export const mergeTreeSha = '3333333333333333333333333333333333333333';
export const mergedSha = '4444444444444444444444444444444444444444';
export const preflightRunId = '7000';

export async function preflightFixture(t, existing) {
  const github = existing || (await startGithubFixture());
  if (!existing) t.after(github.close);
  github.commits.set('main', fixtureOss);
  github.commits.set(previewSha, previewSha);
  github.commits.set(mergedSha, mergedSha);
  const pr = {
    number: 22000,
    state: 'open',
    merged: false,
    title: '🚀 release: 20261203',
    body: 'Release notes',
    html_url: 'https://github.com/example/lobehub/pull/22000',
    head: {
      ref: 'release/weekly-20261203',
      sha: fixtureNextOss,
      repo: { full_name: 'example/lobehub' },
    },
    base: { ref: 'main', sha: fixtureOss },
    merge_commit_sha: previewSha,
  };
  github.state.pullRequest = pr;
  const commits = new Map([
    [
      previewSha,
      {
        sha: previewSha,
        parents: [{ sha: fixtureOss }, { sha: fixtureNextOss }],
        commit: { tree: { sha: mergeTreeSha } },
      },
    ],
    [
      mergedSha,
      {
        sha: mergedSha,
        parents: [{ sha: fixtureOss }, { sha: fixtureNextOss }],
        commit: { tree: { sha: mergeTreeSha } },
      },
    ],
  ]);
  const checks = [];
  const run = {
    id: 7000,
    path: '.github/workflows/desktop-release-request.yml',
    event: 'pull_request',
    head_sha: fixtureNextOss,
    html_url: 'https://github.com/example/lobehub/actions/runs/7000',
  };
  const job = {
    id: 9000,
    run_id: 7000,
    name: 'Preflight desktop sources',
    status: 'completed',
    conclusion: 'success',
  };
  const history = [{ sha: fixtureNextCloud }, { sha: fixtureCloud }];
  const gitlinks = new Map([
    [fixtureNextCloud, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    [fixtureCloud, fixtureOss],
  ]);
  const packages = new Map([
    [fixtureOss, { version: '2.3.6', dependencies: { react: '19.2.0' } }],
    [previewSha, { version: '2.3.7', dependencies: { react: '19.2.0' } }],
  ]);
  const send = (response, status, value) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
    return true;
  };
  github.state.intercept = (request, response, url) => {
    const route = url.pathname.replace('/repos/example/lobehub', '');
    if (url.pathname.startsWith('/repos/example/cloud/') && !url.pathname.includes('/commits/')) {
      if (request.headers.authorization !== 'Bearer cloud-test-token')
        return send(response, 403, {});
      if (url.pathname.endsWith('/commits'))
        return send(response, 200, url.searchParams.get('page') === '1' ? history : []);
      if (url.pathname.endsWith('/contents/lobehub')) {
        const sha = gitlinks.get(url.searchParams.get('ref'));
        return send(response, sha ? 200 : 404, { type: 'submodule', sha });
      }
    }
    const commit = commits.get(route.slice('/commits/'.length));
    if (route.startsWith('/commits/') && commit) {
      const parents = github.parents.get(commit.sha);
      return send(
        response,
        200,
        parents ? { ...commit, parents: parents.map((sha) => ({ sha })) } : commit,
      );
    }
    if (route.startsWith('/compare/')) {
      if (github.state.comparison) return send(response, 200, github.state.comparison);
      const base = route.slice('/compare/'.length).split('...')[0];
      return send(
        response,
        200,
        base === fixtureOss
          ? { status: 'ahead', total_commits: 2, files: [{ filename: 'package.json' }] }
          : { status: 'behind', total_commits: 0, files: [] },
      );
    }
    if (route === '/contents/package.json') {
      const pkg = packages.get(url.searchParams.get('ref'));
      if (!pkg) return send(response, 404, {});
      return send(response, 200, {
        encoding: 'base64',
        content: Buffer.from(JSON.stringify(pkg)).toString('base64'),
      });
    }
    if (/^\/commits\/[^/]+\/check-runs$/.test(route))
      return send(response, 200, { check_runs: checks });
    if (route === '/check-runs' && request.method === 'POST') {
      void (async () => {
        const chunks = [];
        for await (const part of request) chunks.push(part);
        const check = {
          ...JSON.parse(Buffer.concat(chunks)),
          id: 88000 + checks.length,
          app: { slug: 'github-actions' },
        };
        checks.unshift(check);
        send(response, 201, check);
      })();
      return true;
    }
    if (route === '/actions/runs/7000') return send(response, 200, run);
    if (route === '/actions/runs/7000/jobs') return send(response, 200, { jobs: [job] });
    if (route === '/actions/jobs/9000') return send(response, 200, job);
    return false;
  };
  return {
    github,
    pr,
    commits,
    checks,
    run,
    job,
    history,
    gitlinks,
    packages,
    store: createGithubStore(github.options),
  };
}

export async function approveMergedPr(t, github, pr, cloudSha = fixtureCloud) {
  const originalMain = github.commits.get('main');
  const baseSha = github.parents.get(pr.merge_commit_sha)?.[0] || pr.base.sha;
  const data = await preflightFixture(t, github);
  pr.head = {
    ...pr.head,
    sha: pr.head?.sha || fixtureNextOss,
    repo: { full_name: 'example/lobehub' },
  };
  pr.state = 'closed';
  const open = { ...pr, state: 'open', merged: false, merge_commit_sha: previewSha };
  github.commits.set('main', baseSha);
  data.commits.set(previewSha, {
    sha: previewSha,
    parents: [{ sha: baseSha }, { sha: pr.head.sha }],
    commit: { tree: { sha: mergeTreeSha } },
  });
  data.run.head_sha = pr.head.sha;
  await data.store.recordPrPreflight(
    open,
    { ...(await data.store.prSources(open)), cloudSha },
    preflightRunId,
  );
  data.commits.set(pr.merge_commit_sha, {
    sha: pr.merge_commit_sha,
    parents: [{ sha: baseSha }],
    commit: { tree: { sha: mergeTreeSha } },
  });
  github.state.pullRequest = pr;
  github.commits.set('main', originalMain);
  return { ...data, approved: await data.store.approvedPrSources(pr, cloudSha) };
}
