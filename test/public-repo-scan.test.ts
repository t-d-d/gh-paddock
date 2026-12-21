/**
 * The public-repo scan's rules, one finding kind at a time
 * (docs/constraints/public-repo.md). The fitness suite runs the scan over
 * every tracked file; this suite pins what each rule refuses and lets pass.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { scanText } from '../scripts/public-repo-scan.mjs';

const kinds = (path: string, text: string) => scanText(path, text).map((f) => f.kind);
// Built from parts, as in the scan itself: no file may spell the name whole.
const served = ['pod', 'stow'].join('');
// So are the ids each rule refuses, or this file would fail the scan.
const account = ['210987', '654321'].join('');
const installation = ['8123', '4567'].join('');
const sessionId = ['session_01', 'ABCDEFGHIJKLMNOPQRSTUV'].join('');
const issue = ['44', '69'].join('');
const pull = ['12', '34'].join('');

describe('the public-repo scan', () => {
  test('refuses a twelve-digit account id, AWS\'s documented example aside', () => {
    assert.deepEqual(kinds('infra/x.yml', `arn:aws:iam::${account}:role/x`), ['account']);
    assert.deepEqual(kinds('test/x.ts', 'arn:aws:iam::123456789012:role/x'), []);
    assert.deepEqual(kinds('test/x.ts', 'a 13-digit 1234567890123 is no account'), []);
  });

  test('refuses an ARN\'s account id even inside a longer identifier', () => {
    assert.deepEqual(kinds('scripts/x.mjs', `arn:aws:ecs:eu-west-2:${account}:task/paddock/abc`), ['account']);
  });

  test('passes twelve digits inside a hex run of 32 or more: a hash or a commit id', () => {
    // A 64-character sha256 hash and a 40-character commit id, each with an
    // account-shaped run of digits inside, built from parts.
    const sha256 = `${'ab12cd34ef56ab78cd90ef12ab'}${account}${'cd34ef56ab78cd90ef12ab34cd'}`;
    const commit = `${'f1e2d3c4b5a6fe'}${account}${'a6b5c4d3e2f1ab'}`;
    assert.equal(sha256.length, 64);
    const run32 = `${'abcdefabcd'}${account}${'fedcbafedc'}`;
    assert.equal(commit.length, 40);
    assert.equal(run32.length, 32);
    assert.deepEqual(kinds('scripts/x.mjs', run32), []);
    assert.deepEqual(kinds('.claude/skills/x/SKILL.md', `sha256: ${sha256}`), []);
    assert.deepEqual(kinds('.claude/skills/x/SKILL.md', `sha256: ${sha256.toUpperCase()}`), []);
    assert.deepEqual(kinds('.github/workflows/x.yml', `uses: o/a@${commit} # v1`), []);
    assert.deepEqual(kinds('.github/workflows/x.yml', `uses: o/a@${commit.toUpperCase()} # v1`), []);
  });

  test('refuses twelve digits in a hex run shorter than 32, or beside a single hex letter', () => {
    const run31 = `${'abcdefabcd'}${account}${'fedcbafed'}`;
    assert.equal(run31.length, 31);
    assert.deepEqual(kinds('scripts/x.mjs', run31), ['account']);
    assert.deepEqual(kinds('scripts/x.mjs', run31.toUpperCase()), ['account']);
    assert.deepEqual(kinds('scripts/x.mjs', `a${account}`), ['account']);
    assert.deepEqual(kinds('scripts/x.mjs', `${account}F`), ['account']);
  });

  test('still refuses an account id on its own, in an ARN, a registry host and a URL', () => {
    assert.deepEqual(kinds('docs/x.md', `account ${account}`), ['account']);
    assert.deepEqual(kinds('infra/x.yml', `arn:aws:iam::${account}:role/x`), ['account']);
    assert.deepEqual(kinds('infra/x.yml', `${account}.dkr.ecr.eu-west-2.amazonaws.com/paddock:latest`), ['account']);
    assert.deepEqual(kinds('README.md', `https://${account}.signin.aws.amazon.com/console`), ['account']);
  });

  test('refuses a GitHub App installation id', () => {
    assert.deepEqual(kinds('docs/x.md', `installation ${installation}`), ['installation']);
    assert.deepEqual(kinds('docs/x.md', 'installation 42'), []);
  });

  test('refuses an installation id under a key name, in any case', () => {
    assert.deepEqual(kinds('infra/x.yml', `installation_id: ${installation}`), ['installation']);
    assert.deepEqual(kinds('infra/x.json', `"installationId": ${installation}`), ['installation']);
    assert.deepEqual(kinds('scripts/x.sh', `INSTALLATION_ID=${installation}`), ['installation']);
    assert.deepEqual(kinds('infra/x.yml', 'installation_id: 42'), []);
  });

  test('refuses an installation id with a hex letter beside it', () => {
    assert.deepEqual(kinds('docs/x.md', `id${installation}_installation`), ['installation']);
    assert.deepEqual(kinds('docs/x.md', `${installation}app-installation`), ['installation']);
    assert.deepEqual(kinds('docs/x.md', `installation_id${installation}`), ['installation']);
  });

  test('passes a hash or AWS\'s example account after a key that starts with installation', () => {
    const commit = `${'f1e2d3c4b5a6fe01'}${'ab'}${installation}${'a6b5c4d3e2f1ab'}`;
    assert.equal(commit.length, 40);
    assert.deepEqual(kinds('.github/workflows/x.yml', `installation_token: o/a@${commit}`), []);
    assert.deepEqual(kinds('infra/x.yml', 'installation_role: arn:aws:iam::123456789012:role/x'), []);
    assert.deepEqual(kinds('infra/x.yml', `installation_x: 123456789012 ${installation}`), ['installation']);
  });

  test('still refuses any long number after the bare word, a hash\'s digits included', () => {
    const commit = `${'f1e2d3c4b5a6fe01'}${'ab'}${installation}${'a6b5c4d3e2f1ab'}`;
    assert.deepEqual(kinds('docs/x.md', `installation token o/a@${commit}`), ['installation']);
  });

  test('refuses an installation id before the word, but not a hash or AWS\'s example account there', () => {
    assert.deepEqual(kinds('docs/x.md', `${installation} installation`), ['installation']);
    assert.deepEqual(kinds('docs/x.md', `${installation} is the App's installation`), ['installation']);
    assert.deepEqual(kinds('docs/x.md', '42 installation'), []);
    const commit = `${'f1e2d3c4b5a6fe01'}${'ab'}${installation}${'a6b5c4d3e2f1ab'}`;
    assert.equal(commit.length, 40);
    assert.deepEqual(kinds('.github/workflows/x.yml', `uses: o/a@${commit} # installation token`), []);
    assert.deepEqual(kinds('docs/x.md', '123456789012 holds the installation'), []);
    assert.deepEqual(kinds('docs/x.md', `123456789012 installation ${installation}`), ['installation']);
  });

  test('refuses a claude.ai environment or session id, but not a short fake', () => {
    assert.deepEqual(kinds('README.md', sessionId), ['claude-id']);
    assert.deepEqual(kinds('README.md', sessionId.replace('session_', 'env_')), ['claude-id']);
    assert.deepEqual(kinds('README.md', sessionId.replace('session_', 'cse_')), ['claude-id']);
    assert.deepEqual(kinds('README.md', `notes_${sessionId}`), ['claude-id']);
    assert.deepEqual(kinds('test/x.ts', 'session_01OWNER'), []);
    assert.deepEqual(kinds('test/x.ts', 'notes_session_01OWNER'), []);
  });

  test('refuses an issue reference of four or more digits, and passes a hex colour', () => {
    assert.deepEqual(kinds('docs/x.md', `see #${issue}`), ['issue-number']);
    assert.deepEqual(kinds('docs/x.md', `see https://github.com/o/r/pull/${pull}`), ['issue-number']);
    assert.deepEqual(kinds('docs/x.md', `issues/${issue}.md and pull/${pull}.md`), ['issue-number', 'issue-number']);
    assert.deepEqual(kinds('docs/x.md', 'see #12'), []);
    assert.deepEqual(kinds('docs/x.md', 'issues/12.md'), []);
    assert.deepEqual(kinds('docs/x.md', 'known-issues/2026-12.md'), []);
    assert.deepEqual(kinds('docs/x.md', 'color: #1f2937ff'), []);
  });

  test('a doc may name the served service bare; no file names it otherwise, or names its repo', () => {
    assert.deepEqual(kinds('README.md', `first built for ${served}, <https://${served}.com>`), []);
    assert.deepEqual(kinds('docs/pools.md', `the ${served}-test scale set`), ['name']);
    assert.deepEqual(kinds('scripts/x.mjs', `built for ${served}`), ['name']);
    assert.deepEqual(kinds('README.md', `see owner/${served}`), ['repo']);
    assert.deepEqual(kinds('README.md', `https://github.com/Owner/${served.toUpperCase()}`), ['repo']);
  });

  test('reads a file\'s path as well as its text', () => {
    assert.deepEqual(kinds(`test/${served}.test.ts`, ''), ['name']);
  });

  test('refuses each kind of id in a path, at line 0', () => {
    assert.deepEqual(scanText(`infra/${account}-bootstrap.json`, '{}'), [
      { path: `infra/${account}-bootstrap.json`, line: 0, kind: 'account', text: account },
    ]);
    assert.deepEqual(kinds(`docs/installation-${installation}.md`, ''), ['installation']);
    assert.deepEqual(kinds(`docs/${sessionId}.md`, ''), ['claude-id']);
    assert.deepEqual(kinds(`docs/issues/${issue}.md`, ''), ['issue-number']);
  });

  test('refuses an id joined to a word by an underscore in a path, and an issue number at the root', () => {
    assert.deepEqual(kinds(`docs/installation_${installation}.json`, ''), ['installation']);
    assert.deepEqual(kinds(`docs/installation_id_${installation}.json`, ''), ['installation']);
    assert.deepEqual(kinds(`docs/${installation}_installation.json`, ''), ['installation']);
    assert.deepEqual(kinds(`docs/notes_${sessionId}.md`, ''), ['claude-id']);
    assert.deepEqual(kinds(`issues/${issue}.md`, ''), ['issue-number']);
    assert.deepEqual(kinds(`pull/${pull}.md`, ''), ['issue-number']);
  });

  test('refuses the served name in a doc\'s path, where its text may name the service', () => {
    assert.deepEqual(kinds(`docs/${served}.md`, `built for ${served}`), ['name']);
  });

  test('passes a path that holds none of the refused values', () => {
    assert.deepEqual(kinds('infra/bootstrap.json', '{}'), []);
    assert.deepEqual(kinds('test/fixtures/123456789012.json', '{}'), []);
    assert.deepEqual(kinds('docs/issues/12.md', ''), []);
  });
});
