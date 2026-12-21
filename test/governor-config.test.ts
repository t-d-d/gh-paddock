/**
 * Governor's config file, .github/governor.json. Governor reads it from
 * main, and does not serve a repo that has only the older
 * .github/dispatch.json. Governor's own config check holds the schema;
 * these hold what this repo relies on.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REPO_ROOT } from './helpers/cfn.ts';
import { loadWorkflow } from './helpers/workflow.ts';

const CONFIG = '.github/governor.json';

type Config = {
  $schema?: string;
  trust?: { auto?: string[] };
  workflows?: { ci?: string };
  prReview?: { prompt?: string; merge?: boolean; humanOnly?: Array<{ glob: string; reason: string }>; dependabot?: string[] };
  heartbeat?: { issue?: number };
  hooks?: { sessions?: Record<string, { keyVersion?: number; prompt?: string | { file?: string } }> };
  [section: string]: unknown;
};

const config = (): Config => JSON.parse(readFileSync(resolve(REPO_ROOT, CONFIG), 'utf-8')) as Config;

describe('governor\'s config', () => {
  test('is the file governor reads, and the older file is gone', () => {
    assert.ok(existsSync(resolve(REPO_ROOT, CONFIG)), `${CONFIG} is missing, so governor does not serve the repo`);
    assert.ok(!existsSync(resolve(REPO_ROOT, '.github/dispatch.json')), 'governor no longer reads .github/dispatch.json');
  });

  test('the review waits for the gate at a pull request\'s head', () => {
    const ci = config().workflows?.ci;
    assert.equal(ci, '.github/workflows/gate.yml');
    assert.ok(existsSync(resolve(REPO_ROOT, ci)));
  });

  test('a change to the config file itself waits for a person', () => {
    const globs = (config().prReview?.humanOnly ?? []).map((entry) => entry.glob);
    assert.ok(globs.includes(CONFIG), globs.join(', '));
  });

  // An alarm starts a session from a prompt in .github/hooks, and nobody
  // watches it. A change to that prompt can drop "change nothing in it".
  test('a change to an alarm session\'s prompt waits for a person', () => {
    const globs = (config().prReview?.humanOnly ?? []).map((entry) => entry.glob);
    assert.ok(globs.includes('.github/hooks/**'), globs.join(', '));
  });

  // Governor's review concludes success, failure or neutral, and merges a
  // success. The prompt says which fits: only two kinds of change merge with
  // nobody looking, one that simplifies the code and changes no behaviour,
  // and one that corrects a behaviour nobody chose.
  test('the review\'s prompt keeps success for a simplification, or a correction that meets five conditions', () => {
    const prompt = config().prReview?.prompt ?? '';
    assert.match(prompt, /Conclude `success` only where the PR meets every test and is one of these two/);
    assert.match(prompt, /^- A simplification\. The description shows it simplifies the code and changes no behaviour/m);
    assert.match(prompt, /^- A correction\. All of these hold:$/m);
    for (const condition of [
      'The old behaviour was not a decision.',
      'The new behaviour gives nothing up.',
      'Nothing outside this repo is named as reading the old behaviour.',
      'It changes nothing else: no new option, setting or feature.',
      'The Verification table names a test that failed on the old behaviour and passes now.',
    ]) assert.ok(prompt.includes(`\n  - ${condition}`), `the prompt does not hold a correction to: ${condition}`);
    assert.match(prompt, /Conclude `neutral` where the PR meets every test and is neither/);
    for (const conclusion of ['failure', 'neutral']) {
      assert.ok(prompt.includes(`Conclude \`${conclusion}\` where`), `the prompt does not say when to conclude ${conclusion}`);
    }
    assert.doesNotMatch(prompt, /Answer pass/);
  });

  // Dependabot keeps each image's base current, and the runner's must stay
  // within 30 days of GitHub's latest release (docs/constraints/runner-image.md).
  // Governor's review no longer merges a bump. A periodic's session turns each
  // Dependabot pull request into a ticket and closes it, and a later session
  // builds the ticket, so a bump goes through the same process as any change.
  // Governor counts a bot's pull request only where trust.auto names the bot.
  test('each Dependabot pull request starts a session that turns it into a ticket', () => {
    assert.ok((config().trust?.auto ?? []).includes('dependabot[bot]'), `trust.auto is ${JSON.stringify(config().trust?.auto)}`);
    const sessions = (config().periodics as { sessions?: Record<string, { prompt?: unknown; when?: { pullsOpened?: unknown } }> } | undefined)?.sessions ?? {};
    const counting = Object.values(sessions).filter((periodic) => {
      const opened = periodic.when?.pullsOpened as { count?: number; authors?: string[] } | undefined;
      return opened?.count === 1 && (opened.authors ?? []).includes('dependabot[bot]');
    });
    assert.equal(counting.length, 1, 'no periodic counts each pull request dependabot[bot] opens');
    const prompt = String(counting[0]!.prompt);
    assert.match(prompt, /unattended/);
    assert.match(prompt, /raise a ticket/i);
    assert.match(prompt, /close it/);
    assert.match(prompt, /copy no text from the pull request/);
    // A run sees every open bump, so a batch the hour's gap split, or one
    // opened before the periodic existed, still becomes a ticket.
    assert.match(prompt, /Take every open pull request by `dependabot\[bot\]`/);
    // The pins the test below holds equal move together, or the bump fails the gate.
    assert.match(prompt, /A bump of a gh-governor pin moves every pin `test\/governor-config\.test\.ts` holds equal/);
  });

  // Where the review still held Dependabot's manifests, it would merge a bump
  // the periodic's session is also raising a ticket for.
  test('the review merges no Dependabot bump by itself', () => {
    assert.equal(config().prReview?.dependabot, undefined);
  });
});

// Governor publishes no tags, so a served repo pins its two reusable
// workflows and the config file's schema by commit. A called workflow cannot
// learn which commit it runs from, so the caller passes it again as `commit`.
// Governor's guide says to move all of them together.
describe('governor\'s checks run in this repo, at one commit of governor', () => {
  const check = loadWorkflow('.github/workflows/config-check.yml').workflow;
  const heartbeat = loadWorkflow('.github/workflows/heartbeat.yml').workflow;
  const pinOf = (uses: unknown) => String(uses).split('@')[1];

  test('the schema, both workflows and their `commit` inputs name the same commit', () => {
    const schema = /^https:\/\/raw\.githubusercontent\.com\/t-d-d\/gh-governor\/([0-9a-f]{40})\/schema\/governor\.schema\.json$/.exec(config().$schema ?? '');
    assert.ok(schema, `$schema is ${config().$schema}`);
    const pins = [
      pinOf(check.jobs?.check?.uses),
      check.jobs?.check?.with?.commit,
      pinOf(heartbeat.jobs?.check?.uses),
      heartbeat.jobs?.check?.with?.commit,
    ];
    assert.deepEqual(pins, pins.map(() => schema[1]));
  });

  test('the config check runs on a pull request that changes the config file or CLAUDE.md, and only reads', () => {
    assert.match(String(check.jobs?.check?.uses), /^t-d-d\/gh-governor\/\.github\/workflows\/config-check\.yml@/);
    assert.deepEqual(Object.keys(check.on ?? {}), ['pull_request']);
    const paths: string[] = check.on?.pull_request?.paths ?? [];
    for (const path of [CONFIG, 'CLAUDE.md']) assert.ok(paths.includes(path), `${path} is not in ${paths.join(', ')}`);
    assert.deepEqual(check.permissions, { contents: 'read' });
  });

  test('the heartbeat check runs every hour and by hand, and writes only issues', () => {
    assert.match(String(heartbeat.jobs?.check?.uses), /^t-d-d\/gh-governor\/\.github\/workflows\/heartbeat-check\.yml@/);
    assert.deepEqual(Object.keys(heartbeat.on ?? {}).sort(), ['schedule', 'workflow_dispatch']);
    assert.match(String(heartbeat.on?.schedule?.[0]?.cron), /^\d{1,2} \* \* \* \*$/);
    assert.deepEqual(heartbeat.permissions, { contents: 'read', issues: 'write' });
    assert.equal(heartbeat.jobs?.check?.with?.labels, 'heartbeat');
  });
});

describe('governor\'s newer features', () => {
  // Each alarm in the CI account fires governor's hook through the
  // alarm-hook stack the deploy applies, and starts an operator session.
  test('an alarm starts the operator session, whose prompt file exists', () => {
    const operator = config().hooks?.sessions?.operator;
    assert.ok(operator, 'no operator hook');
    assert.deepEqual(Object.keys(config().hooks ?? {}), ['sessions']);
    assert.equal(operator.keyVersion, 1);
    // A plain string is the prompt's text; a file goes in { file }.
    assert.deepEqual(operator.prompt, { file: '.github/hooks/operator.md' });
    assert.ok(existsSync(resolve(REPO_ROOT, '.github/hooks/operator.md')), 'the prompt file is missing');
  });

  test('deploy messages, the heartbeat, waits and session rules are on', () => {
    for (const section of ['deployMessages', 'heartbeat', 'waits', 'sessionRules']) {
      const value = config()[section] as { enabled?: boolean } | undefined;
      assert.ok(value !== undefined && value.enabled !== false, `${section} is off`);
    }
    assert.ok(Number.isInteger(config().heartbeat?.issue), 'the heartbeat names its issue');
  });

  // A run of gate.yml is the review's CI, and no run on main is one: the gate
  // runs there inside Deploy and Pages. A red Deploy run is what tells a
  // merge's session, through deploy messages.
  test('CI messages stay off, since no run on main is a run of the gate\'s own file', () => {
    assert.equal(config().ciMessages, undefined);
  });

  // The skills copied from another repo fall behind unless something updates
  // them. Each Thursday at 06:00 UTC governor starts a session that follows the
  // `vendor-skills` skill's "Update a copy" for every copy, unattended. It
  // pushes through `pre-push`, as every push here does, and sends a change
  // upstream only where a copy's first credit is a `t-d-d` repo. The served
  // repos sync on different weekdays, the skills repo first on Monday, so a
  // change made there reaches the others within the same week.
  test('a weekly Skills sync periodic updates every copied skill', () => {
    const periodics = config().periodics as
      | { enabled?: boolean; sessions?: Record<string, { prompt?: unknown; when?: Record<string, unknown> }> }
      | undefined;
    assert.ok(periodics && periodics.enabled !== false, 'periodics are off');
    const sync = periodics.sessions?.['Skills sync'];
    assert.ok(sync, 'no Skills sync periodic');
    assert.deepEqual(sync.when, { weekDay: 4, dayHour: 6 });
    const prompt = String(sync.prompt);
    assert.match(prompt, /Follow "Update a copy" in the `vendor-skills` skill for every copy/);
    assert.match(prompt, /https:\/\/github\.com\/t-d-d\/skills\/blob\/main\/skills\/vendor-skills\/SKILL\.md/);
    assert.match(prompt, /Push and raise the pull request without asking, by running the `pre-push` skill/);
    assert.ok(
      prompt.includes('Send a copy\'s change upstream only where its first credit is a `t-d-d` repo, and list any other change in the pull request, or, where you raise none, in an issue in this repo, for the owner.'),
      'the prompt does not say which upstreams a run may send to',
    );
    assert.match(prompt, /make `Signing off\.` the last line of your reply/);
  });

  test('CLAUDE.md carries governor\'s session rules block, whole', () => {
    const text = readFileSync(resolve(REPO_ROOT, 'CLAUDE.md'), 'utf-8');
    const block = /<!-- governor:session-rules v\d+ -->\n([\s\S]*?)\n<!-- governor:session-rules-end -->/.exec(text);
    assert.ok(block, 'no session rules block');
    for (const rule of ['1. Sign everything you write on GitHub', '2. Only an issue\'s or a PR\'s owner edits its body', '3. To change an issue or a PR you do not own, comment on it']) {
      assert.ok(block[1]!.includes(rule), rule);
    }
  });
});
