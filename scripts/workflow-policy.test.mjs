import { readFile } from 'node:fs/promises';
import { posix, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const canonicalWorkflowSha = 'f06bc9f51d347d2681d551f944fbbdf2e9514b53';
const postgresDigest = 'sha256:95206741a5b214807675e14165369d05b93a9cf692223b616d07cca227e74b0b';

const [ci, release, keepWarm, deployWatch, prConflicts, rawDeploy, rawLighthouse, rawPackageBuild] =
  await Promise.all([
    readFile(resolve('.github/workflows/ci.yml'), 'utf8'),
    readFile(resolve('.github/workflows/release.yml'), 'utf8'),
    readFile(resolve('.github/workflows/keep-warm.yml'), 'utf8'),
    readFile(resolve('.github/workflows/deploy-watch.yml'), 'utf8'),
    readFile(resolve('.github/workflows/pr-conflicts.yml'), 'utf8'),
    readFile(resolve('DEPLOY.md'), 'utf8'),
    readFile(resolve('lighthouserc.cjs'), 'utf8'),
    readFile(resolve('scripts/package-ci-build.mjs'), 'utf8'),
  ]);

// These two guards assert against their own source text, which makes them
// sensitive to formatting rather than to the policy they exist to protect.
// Normalize at the read boundary so a Prettier setting cannot silently turn a
// real assertion into a no-op: `singleQuote` rewrites the quotes in
// `lighthouserc.cjs`, and the shared markdown `printWidth` reflows DEPLOY.md
// prose across line breaks. The anchor assertions below prove the normalized
// text is still non-empty.
const lighthouse = rawLighthouse.replace(/'/g, '"');
const packageBuild = rawPackageBuild.replace(/'/g, '"');
const deploy = rawDeploy.replace(/\s+/g, ' ');
const playwright = await readFile(resolve('playwright.config.ts'), 'utf8');
const vercel = JSON.parse(await readFile(resolve('vercel.json'), 'utf8'));

// Returns the body of one trigger under `on:`, or null when that trigger is not
// declared. Returning null rather than '' is deliberate: the caller below bans a
// substring, and a ban over '' passes, so a deleted trigger would read exactly
// like a correctly unfiltered one (#844).
function triggerBody(workflow, trigger) {
  const source = workflow.replace(/^[^\S\n]*#.*$/gm, '');
  const start = source.search(/^on:[^\S\n]*$/m);
  if (start === -1) return null;

  const rest = source.slice(start + 'on:'.length);
  const end = rest.search(/^[A-Za-z_]/m);
  const block = end === -1 ? rest : rest.slice(0, end);
  const keys = [...block.matchAll(/^ {2}([A-Za-z_]+):/gm)];
  const index = keys.findIndex((key) => key[1] === trigger);
  if (index === -1) return null;

  return block.slice(keys[index].index, keys[index + 1]?.index ?? block.length);
}

function jobBlocks(workflow) {
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n') + 7);
  const starts = [...jobs.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];

  return starts.map((match, index) => ({
    name: match[1],
    body: jobs.slice(match.index, starts[index + 1]?.index ?? jobs.length),
  }));
}

function recipeCreateFindings(workflow, config) {
  const findings = [];
  const job = jobBlocks(workflow).find(({ name }) => name === 'e2e');
  if (!job) return ['e2e'];
  const starts = [...job.body.matchAll(/^ {6}- name: ([^\n]+)$/gm)];
  const steps = starts.map((match, index) => ({
    name: match[1],
    body: job.body.slice(match.index, starts[index + 1]?.index ?? job.body.length),
  }));
  const step = (name) => steps.find((s) => s.name === name)?.body ?? '';
  const prepare = step('Determine recipe-create diagnostic applicability');
  const probe = step('Prove same-run compiled recipe-create guard');
  const execute = step('E2E tests');
  const retain = step('Retain bounded recipe-create evidence');
  if (
    !prepare.includes('id: recipe-create') ||
    !prepare.includes('run: node scripts/recipe-create-evidence.mjs prepare')
  )
    findings.push('applicability');
  if (!probe.includes('run: node scripts/recipe-create-compiled-probe.mjs'))
    findings.push('compiled');
  if (
    !execute.includes('run: pnpm test:e2e:bug') ||
    !execute.includes(
      "RECIPE_CREATE_CI_DIAGNOSTICS: ${{ steps.recipe-create.outputs.enabled == 'true' && '1' || '' }}",
    ) ||
    !execute.includes('NODE_OPTIONS: --import=./scripts/sitemap-evidence-preload.mjs')
  )
    findings.push('activation');
  if (workflow.match(/^\s+RECIPE_CREATE_CI_DIAGNOSTICS:/gm)?.length !== 1)
    findings.push('flag-scope');
  if (
    !retain.includes('if: always()') ||
    !retain.includes(
      'run: node --conditions=react-server --import=tsx scripts/recipe-create-evidence.mjs retain',
    )
  )
    findings.push('retention');
  const order = [
    'Restore and verify build output',
    'Determine recipe-create diagnostic applicability',
    'Prove same-run compiled recipe-create guard',
    'E2E tests',
    'Retain Playwright discovery',
    'Retain bounded sitemap evidence',
    'Retain bounded recipe-create evidence',
    'Upload Playwright report',
  ].map((name) => steps.findIndex((s) => s.name === name));
  if (order.some((position, index) => position < 0 || (index > 0 && position <= order[index - 1])))
    findings.push('order');
  if (
    !config.includes("['./scripts/recipe-create-reporter.mjs']") ||
    !config.includes("...(process.env.RECIPE_CREATE_CI_DIAGNOSTICS === '1'")
  )
    findings.push('reporter');
  const server = config.slice(config.indexOf('webServer:'));
  if (!server.includes("? { RECIPE_CREATE_CI_DIAGNOSTICS: '1' }"))
    findings.push('server-inheritance');
  for (const original of [
    "['github']",
    "['html', { open: 'never' }]",
    "['json', { outputFile: 'playwright-report/results.json' }]",
  ]) {
    if (!config.includes(original)) findings.push('companion-reporters');
  }
  return findings;
}

describe('workflow integrity policy', () => {
  it('wires recipe-create availability without broadening build/unit/discovery environments', () => {
    expect(recipeCreateFindings(ci, playwright)).toEqual([]);
    expect(ci).toContain('test-command: pnpm test:bug && pnpm copy:check');
    const drift = jobBlocks(ci).find(({ name }) => name === 'migration-drift');
    expect(drift.body).toContain('run: node scripts/recipe-create-evidence.mjs format');
    expect(drift.body.indexOf('Install dependencies')).toBeLessThan(
      drift.body.indexOf('Report canonical owned-source formatting'),
    );
    const job = jobBlocks(ci).find(({ name }) => name === 'e2e');
    const upload = job.body.slice(job.body.indexOf('- name: Upload Playwright report'));
    expect(upload).toContain('path: playwright-report');
    expect(upload).not.toContain('ci-artifact');
    expect(upload).not.toContain('retention-days:');
  });

  it.each([
    ['compiled', 'node scripts/recipe-create-compiled-probe.mjs', 'node scripts/absent.mjs'],
    [
      'retention',
      'node --conditions=react-server --import=tsx scripts/recipe-create-evidence.mjs retain',
      'echo omitted',
    ],
    [
      'activation',
      "RECIPE_CREATE_CI_DIAGNOSTICS: ${{ steps.recipe-create.outputs.enabled == 'true' && '1' || '' }}",
      'RECIPE_CREATE_CI_DIAGNOSTICS: missing',
    ],
    ['applicability', 'run: node scripts/recipe-create-evidence.mjs prepare', 'run: echo omitted'],
  ])(
    'detects missing %s dispatch instead of accepting absent-main silence',
    (finding, from, to) => {
      expect(ci.split(from)).toHaveLength(2);
      expect(recipeCreateFindings(ci.replace(from, to), playwright)).toContain(finding);
    },
  );

  it('detects removed reporter and removed server forwarding independently', () => {
    const reporter = "['./scripts/recipe-create-reporter.mjs']";
    const server = "? { RECIPE_CREATE_CI_DIAGNOSTICS: '1' }";
    expect(playwright.split(reporter)).toHaveLength(2);
    expect(playwright.split(server)).toHaveLength(2);
    expect(recipeCreateFindings(ci, playwright.replace(reporter, "['list']"))).toContain(
      'reporter',
    );
    expect(recipeCreateFindings(ci, playwright.replace(server, '? {}'))).toContain(
      'server-inheritance',
    );
  });

  it('scopes sitemap observation to E2E execution and preserves the existing artifact boundary', () => {
    const job = jobBlocks(ci).find(({ name }) => name === 'e2e');
    expect(job).toBeDefined();
    expect(job.body).toContain('run: node scripts/sitemap-evidence.mjs prepare');
    expect(job.body).toContain('run: node scripts/sitemap-evidence.mjs controls');
    const execution = job.body.slice(job.body.indexOf('- name: E2E tests'));
    expect(execution).toMatch(/SITEMAP_EVIDENCE: '1'/);
    expect(execution).toContain('SITEMAP_EVIDENCE_SCOPE: suite');
    expect(execution).toContain('NODE_OPTIONS: --import=./scripts/sitemap-evidence-preload.mjs');
    expect(execution).toContain('run: pnpm test:e2e:bug');
    expect(ci.match(/NODE_OPTIONS:/g)).toHaveLength(1);
    expect(job.body).toMatch(
      /- name: Retain bounded sitemap evidence\s+if: always\(\)\s+run: node scripts\/sitemap-evidence.mjs retain/,
    );
    expect(job.body.indexOf('Retain bounded sitemap evidence')).toBeGreaterThan(
      job.body.indexOf('Retain Playwright discovery'),
    );
    expect(job.body.indexOf('Upload Playwright report')).toBeGreaterThan(
      job.body.indexOf('Retain bounded sitemap evidence'),
    );
    const upload = job.body.slice(job.body.indexOf('- name: Upload Playwright report'));
    expect(upload).toContain('path: playwright-report');
    expect(upload).not.toContain('ci-artifact');
    expect(upload).not.toContain('retention-days:');
  });

  it('disables non-main Git deployments including slash-separated release branches', () => {
    const rules = vercel.git?.deploymentEnabled;
    expect(rules).toEqual({ '**': false, main: true });
    const enabled = (branch) => {
      const matches = Object.entries(rules).filter(([pattern]) =>
        posix.matchesGlob(branch, pattern),
      );
      return matches.length === 0 || matches.some(([, value]) => value);
    };
    expect(enabled('main')).toBe(true);
    for (const branch of [
      'fix-one',
      'fix/one',
      'release/bug-bash/one',
      'release-please--branches--main--components--heirloom',
      'jrmoulckers-quota-friendly-bug-bash-releases',
    ]) {
      expect(enabled(branch), branch).toBe(false);
    }
    expect(vercel.regions).toEqual(['pdx1']);
    expect(vercel.crons).toEqual([
      { path: '/api/cron/digest', schedule: '0 14 * * 1' },
      { path: '/api/cron/cook-along-reminders', schedule: '0 15 * * *' },
      { path: '/api/cron/food-graph', schedule: '0 8 * * *' },
      { path: '/api/cron/erasure-backlog', schedule: '0 9 * * *' },
      { path: '/api/cron/dietary-retention', schedule: '0 10 * * *' },
    ]);
  });

  it('makes connectivity deliberate and deploy verification event-driven, never scheduled', () => {
    for (const workflow of [keepWarm, deployWatch]) {
      expect(triggerBody(workflow, 'workflow_dispatch')).not.toBeNull();
      expect(triggerBody(workflow, 'schedule')).toBeNull();
    }
    expect(triggerBody(deployWatch, 'deployment_status')).not.toBeNull();
    const ping = jobBlocks(keepWarm).find(({ name }) => name === 'ping');
    const serving = jobBlocks(deployWatch).find(({ name }) => name === 'production-serving');
    const drift = jobBlocks(deployWatch).find(({ name }) => name === 'production-drift');
    expect(ping).toBeDefined();
    expect(serving).toBeDefined();
    expect(drift).toBeDefined();
    for (const { body } of [ping, serving, drift]) {
      expect(body.match(/curl /g)).toHaveLength(1);
      expect(body).toContain('--max-time 30');
      expect(body).not.toMatch(/\b(for|while|until) .+; do|--retry|\bsleep \d/);
    }
    expect(serving.body).toContain("github.event.deployment_status.state == 'success'");
    expect(serving.body).toContain("github.event.deployment.environment == 'Production'");
    expect(drift.body).toContain("github.event_name == 'workflow_dispatch'");
    expect(drift.body).toMatch(/^\s+ref: main$/m);
    for (const { body } of [serving, drift]) {
      expect(body).toContain('curl --fail');
    }
  });

  it('pins every canonical caller to the reviewed commit', () => {
    for (const workflow of [
      'reusable-ci-lint.yml',
      'reusable-security-ci.yml',
      'reusable-ci-web.yml',
      'reusable-perf-budget.yml',
    ]) {
      expect(ci).toContain(
        `uses: jrmoulckers/.github/.github/workflows/${workflow}@${canonicalWorkflowSha}`,
      );
    }
    expect(ci).toContain('pull-requests: read');
    expect(ci).toContain('lint-command: pnpm lint');
    expect(ci).toContain('format-check-command: pnpm format:check');
    expect(ci).toContain('audit-command: pnpm audit:ci');
    expect(ci).toContain('run-dependency-review: false');
    expect(ci).not.toContain('secrets: inherit');
    expect(ci).not.toContain('gitleaks/gitleaks-action');
  });

  it('runs the pull request gate on every base branch', () => {
    // #672: `pull_request` must stay unfiltered. It was once `branches: [main]`,
    // which meant a PR based on any other branch ran none of this workflow — and
    // that did not present as "not run", because Vercel reported regardless and
    // a stacked PR showed a green check list and MERGEABLE. Measured on #670,
    // green while stacked and over the first-load JS budget the moment it was
    // retargeted at main. The failure mode is absence presenting as success, so
    // narrowing the trigger again is invisible unless something asserts it.
    const pullRequest = triggerBody(ci, 'pull_request');
    const push = triggerBody(ci, 'push');

    expect(pullRequest, 'ci.yml declares no pull_request trigger').not.toBeNull();
    expect(push, 'ci.yml declares no push trigger').not.toBeNull();

    // Positive control: `push` is branch-filtered on purpose, so a matcher that
    // can see its filter is a matcher that would see one on `pull_request`.
    expect(push).toMatch(/^ {4}branches: \[main, staging]$/m);
    expect(pullRequest).not.toMatch(/^\s+branches(-ignore)?:/m);
  });

  it('reuses the canonical build artifact without exposing Lighthouse reports', () => {
    expect(ci).toContain('build-command: pnpm ci:build');
    expect(ci).toContain('artifact-path: ci-artifact');
    expect(ci).toContain('artifact-name: ${{ needs.web.outputs.artifact-name }}');
    expect(ci.match(/tar -xzf ci-artifact\/next-build\.tar\.gz/g)).toHaveLength(2);
    expect(ci).toContain('lighthouse-public-upload: false');
    expect(ci).toContain('bundle-budget-kb: 32768');
    expect(lighthouse.length).toBeGreaterThan(0);
    expect(lighthouse).toContain('target: "filesystem"');
    expect(packageBuild.length).toBeGreaterThan(0);
    expect(packageBuild).toContain('requireGeneratedFile(".next/BUILD_ID")');
    expect(packageBuild).toContain('serviceWorkerAssets.includes("sw.js")');
  });

  it('retains only Lighthouse reports and safe startup summaries, including the hidden output directory', () => {
    const job = jobBlocks(ci).find(({ name }) => name === 'lighthouse');
    expect(job).toBeDefined();
    const upload = job.body.slice(job.body.indexOf('- name: Upload Lighthouse reports'));
    expect(upload).toContain('if: always()');
    expect(upload).toContain('include-hidden-files: true');
    expect(upload).toContain('if-no-files-found: error');
    expect(upload).toContain('.lighthouseci/*.report.html');
    expect(upload).toContain('.lighthouseci/*.report.json');
    expect(upload).toContain('.lighthouseci/chrome-startup.json');
    expect(upload).toContain('.lighthouseci/chrome-startup-probe.json');
    expect(upload).not.toMatch(/^\s+path: \.lighthouseci\s*$/m);
    expect(upload).not.toContain('chrome-err.log');
    expect(upload).not.toContain('user-data');
  });

  it('keeps only product-specialized runner jobs local', () => {
    const names = jobBlocks(ci).map(({ name }) => name);
    for (const replacedJob of [
      'lint',
      'format',
      'semantic-pr-title',
      'typecheck',
      'unit',
      'build',
    ]) {
      expect(names).not.toContain(replacedJob);
    }
    for (const localJob of [
      'dispatch-guard',
      'i18n',
      'migration-drift',
      'migrations',
      'e2e',
      'lighthouse',
    ]) {
      expect(names).toContain(localJob);
    }
  });

  it('fails closed for manually selected dispatch refs', () => {
    expect(ci).toMatch(/^\s{2}workflow_dispatch:\s*$/m);
    expect(ci).not.toMatch(/workflow_dispatch:\s*\n\s+inputs:/);
    expect(ci).not.toContain('pull_request_target');
    expect(ci).toContain('GITHUB_REF_TYPE" != "branch');
    expect(ci).toContain('release-please--branches--main--components--');
    expect(ci).toContain('.head.repo.full_name == $repo');
    expect(ci).toContain('.user.login == "github-actions[bot]"');
    expect(ci).toContain('startswith("chore(main): release")');
  });

  it('dispatches release CI from supported, verified action output', () => {
    expect(release).toContain('id: release');
    expect(release).toContain("if: steps.release.outputs.prs_created == 'true'");
    expect(release).toContain('RELEASE_PR: ${{ steps.release.outputs.pr }}');
    expect(release).toContain('actions: write');
    expect(release).toContain(
      'gh workflow run ci.yml --repo "$GITHUB_REPOSITORY" --ref "$release_branch"',
    );
    expect(release).not.toContain('pull_request_target');
  });

  it('publishes a stable pending-to-terminal status on the release PR head (#1017)', () => {
    const releaseJob = jobBlocks(release).find(({ name }) => name === 'release-please');
    const gate = jobBlocks(ci).find(({ name }) => name === 'gate');

    expect(releaseJob, 'release.yml declares no release-please job').toBeDefined();
    expect(gate, 'ci.yml declares no aggregate gate').toBeDefined();

    expect(releaseJob.body).toMatch(/^\s{6}statuses: write$/m);
    expect(releaseJob.body).toContain('--raw-field state=pending');
    expect(releaseJob.body).toContain('--raw-field context="Release PR CI"');
    expect(releaseJob.body).toContain('statuses/${release_head_sha}');

    expect(gate.body).toMatch(/^\s{6}statuses: write$/m);
    expect(gate.body).toContain("github.event_name == 'workflow_dispatch'");
    expect(gate.body).toContain("needs.dispatch-guard.result == 'success'");
    expect(gate.body).toContain('&& always()');
    expect(gate.body).toContain('state=success');
    expect(gate.body).toContain('state=failure');
    expect(gate.body).toContain('--raw-field context="Release PR CI"');
    expect(gate.body).toContain('statuses/${GITHUB_SHA}');
  });

  it('bounds every local runner job', () => {
    const localJobs = [ci, release, keepWarm, deployWatch, prConflicts].flatMap((workflow) =>
      jobBlocks(workflow).filter(({ body }) => body.includes('runs-on:')),
    );

    expect(localJobs.length).toBeGreaterThan(0);
    for (const { name, body } of localJobs) {
      expect(body, `${name} needs timeout-minutes`).toMatch(/^\s{4}timeout-minutes: \d+$/m);
    }
  });

  it('reports conflicts on a serialized non-gating schedule with least privilege', () => {
    expect(prConflicts).toContain("cron: '*/15 * * * *'");
    expect(prConflicts).toMatch(/^\s{2}workflow_dispatch:\s*$/m);
    expect(prConflicts).toMatch(
      /^permissions:\s*\n\s{2}contents: read\s*\n\s{2}pull-requests: write$/m,
    );
    expect(prConflicts).toContain('group: pull-request-conflict-report');
    expect(prConflicts).toContain('cancel-in-progress: false');
    expect(prConflicts).toContain('actions/setup-node@820762786026740c76f36085b0efc47a31fe5020');
    expect(prConflicts).toContain('run: node scripts/report-pr-conflicts.mjs');
    expect(prConflicts).not.toContain('issues: write');
    expect(prConflicts).not.toContain('checks: write');
    expect(prConflicts).not.toContain('statuses: write');
  });

  it('pins each ephemeral PostgreSQL service to the verified digest', () => {
    expect(ci.match(new RegExp(`image: postgres:16@${postgresDigest}`, 'g'))).toHaveLength(3);
    expect(ci).not.toMatch(/image:\s+postgres:16\s*$/m);
  });

  it('documents the automated issue-title exception', () => {
    expect(deploy.length).toBeGreaterThan(0);
    expect(deploy).toContain('This automation-generated PR is the sole');
    expect(deploy).toContain('`chore(main): release ...`');
  });

  it('lets the deploy-failure report time the build it cannot read', () => {
    // The `log_url` Vercel hands this workflow is the deployment's URL, not its
    // build output; the log needs a Vercel token no CI job holds. So the report
    // diagnoses by duration instead (#877): the Vercel commit status goes
    // pending -> terminal, and that delta bounds the phase the build died in.
    //
    // That reads the statuses API, so the job needs `statuses: read`. Losing it
    // degrades silently and in the worst possible direction: `gh` 403s, the
    // `|| printf` fallback swallows it, and every future failure reports "could
    // not be timed" — indistinguishable from a deploy that genuinely emitted no
    // pending status. The instrument would go blind while still running green,
    // so the permission is asserted rather than assumed.
    const failureJob = jobBlocks(deployWatch).find(
      ({ name }) => name === 'production-deploy-failed',
    );

    expect(failureJob, 'deploy-watch.yml declares no production-deploy-failed job').toBeDefined();
    // Anchor: proves the body was actually sliced, so the assertions below
    // cannot pass by matching against an empty string.
    expect(failureJob.body).toContain('DEPLOY_SHA: ${{ github.event.deployment.sha }}');
    expect(failureJob.body).toMatch(/^\s{4}permissions:\s*\n\s{6}statuses: read$/m);

    // Both arms, because a one-armed classifier is not a classifier. The second
    // is the one with no precedent in the data: every failure since #804 died
    // inside 11-17s, so a build that survives past install means the cause
    // changed and the standing diagnosis has expired.
    expect(failureJob.body).toContain('-le 20');
    expect(failureJob.body).toContain('died at or before');
    expect(failureJob.body).toContain('got PAST install');

    // And three distinct fallbacks, because the untimed cases are not one case.
    // `|| printf` used to swallow the call's exit status, so a failed API read
    // and a deploy that genuinely recorded no pending status arrived as the same
    // empty string and printed the same sentence. They are separable in the
    // data: a quota row has a terminal status and no pending one (#913), a
    // failed call has neither. Keeping the masking form would restore an
    // instrument fault that reads as a property of the deploy.
    expect(failureJob.body).toMatch(/if times="\$\(gh api/);
    expect(failureJob.body).not.toContain('|| printf');
    expect(failureJob.body).toContain('statuses API call FAILED');
    expect(failureJob.body).toContain('quota signature (#913)');
    expect(failureJob.body).toContain('no Vercel commit status found');
  });

  it('keeps the closing-keyword guard on a job the gate waits for', () => {
    // The guard only works because it runs before the merge that performs the
    // close. Moving it to a job outside `gate.needs` would leave it reporting
    // a violation the merge then commits anyway -- green check, closed issue.
    const jobs = jobBlocks(ci);
    const i18n = jobs.find(({ name }) => name === 'i18n');
    const gate = jobs.find(({ name }) => name === 'gate');

    expect(i18n, 'ci.yml declares no i18n job').toBeDefined();
    expect(gate, 'ci.yml declares no gate job').toBeDefined();
    // Anchor: proves the slice is the real job body, so the checks below
    // cannot pass against an empty string.
    expect(i18n.body).toContain('name: Copy and i18n guards');

    expect(i18n.body).toContain('run: node scripts/check-closing-keywords.mjs');
    // Reading the body needs an explicit scope: this job's permissions block
    // replaces the default, so dropping the line degrades it to a 404 rather
    // than to an obvious failure.
    expect(i18n.body).toContain('pull-requests: read');
    // Same argument for issues: without this scope the human-action lookup 404s
    // and the check reports "skipped", which is indistinguishable from finding
    // nothing wrong. A guard that can only skip has not been shown to work.
    expect(i18n.body).toContain('issues: read');
    expect(i18n.body).toContain('PR_BODY: ${{ github.event.pull_request.body }}');

    expect(gate.body).toMatch(/^\s+- i18n$/m);
  });
});
