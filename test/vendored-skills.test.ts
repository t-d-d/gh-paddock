/**
 * A skill copied from another repo (`.claude/skills/<name>/`, with a
 * `credits` list in its `SKILL.md`). The copy is kept the same as its
 * upstream but for the section the repo owns, so a later session can update
 * it from a diff. The copy tells a session what to read before editing it,
 * beside its credits, where a session opening the file meets the line.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import eslintConfig from '../eslint.config.js';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const SKILLS = '.claude/skills/';
const EXPECTED = ['constraints', 'fetch-ticket', 'pr-description', 'pre-push', 'unslop'];

type Credit = { skill?: unknown; url?: unknown };

const frontOf = (folder: string) => /^---\n([\s\S]*?)\n---\n/.exec(read(`${SKILLS}${folder}/SKILL.md`))?.[1] ?? '';
const creditsOf = (folder: string) => (yaml.load(frontOf(folder)) as { metadata?: { credits?: Credit[] } } | undefined)?.metadata?.credits ?? [];
/** Every skill with a `credits` block is a copy, whichever repo it came from. */
const copies = () => readdirSync(new URL(SKILLS, root)).filter((folder) => /^ {2}credits:$/m.test(frontOf(folder)));
const filesOf = (folder: string) => readdirSync(new URL(`${SKILLS}${folder}/`, root), { recursive: true, encoding: 'utf8' });
const isScript = (file: string) => /\.[cm]?[jt]s$/.test(file);
const isTest = (file: string) => /\.test\.[cm]?[jt]s$/.test(file);
/** The repo's own section of a copy, which closes the file. */
const closingOf = (folder: string) => {
  const parts = read(`${SKILLS}${folder}/SKILL.md`).split('\n## Running it here\n');
  assert.equal(parts.length, 2, `${folder}: one "Running it here" section`);
  const closing = parts[1] ?? '';
  assert.doesNotMatch(closing, /^## /m, `${folder}: "Running it here" closes the file`);
  return closing;
};

describe('a skill copied from another repo', () => {
  test('constraints, fetch-ticket, pr-description, pre-push and unslop are copies of the skills in t-d-d/skills', () => {
    for (const folder of EXPECTED) {
      assert.ok(copies().includes(folder), `${folder} is a copy: the copies are ${copies().join(', ') || 'none'}`);
      assert.match(String(creditsOf(folder)[0]?.url), new RegExp(`^https://github\\.com/t-d-d/skills/blob/[0-9a-f]{40}/skills/${folder}/SKILL\\.md$`), folder);
    }
  });

  test('every copy pins its first credit to a full commit id', () => {
    for (const folder of copies()) {
      const first = creditsOf(folder)[0];
      assert.equal(first?.skill, folder, `${folder}: the first credit names the skill`);
      assert.match(String(first?.url), /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[0-9a-f]{40}\/.+\/SKILL\.md$/, `${folder}: pinned to a commit`);
    }
  });

  test('every copy says, just above its credits, what to read before editing it', () => {
    for (const folder of copies()) {
      assert.match(frontOf(folder), /^metadata:\n {2}# A copy\. Before editing it, read https:\/\/github\.com\/t-d-d\/skills\/blob\/main\/skills\/vendor-skills\/SKILL\.md\n {2}credits:$/m, folder);
    }
  });

  test('unslop keeps the credit to its first author and its licence, and no UPSTREAM.md', () => {
    const credits = creditsOf('unslop');
    assert.equal(credits.length, 2);
    assert.match(String(credits[1]?.url), /^https:\/\/github\.com\/cursor\/plugins\/blob\/[0-9a-f]{40}\/pstack\/skills\/unslop\/SKILL\.md$/);
    assert.ok(existsSync(new URL(`${SKILLS}unslop/LICENSE`, root)), 'the MIT licence travels with the copy');
    for (const folder of readdirSync(new URL(SKILLS, root))) {
      assert.ok(!existsSync(new URL(`${SKILLS}${folder}/UPSTREAM.md`, root)), `${folder}: its credits say where it came from`);
    }
  });

  test('the test command runs each copied script\'s test', () => {
    const command = (JSON.parse(read('package.json')) as { scripts: { test: string } }).scripts.test;
    const tests = copies().flatMap((folder) => filesOf(folder).filter(isTest).map((file) => `${SKILLS}${folder}/${file}`));
    assert.ok(tests.includes(`${SKILLS}constraints/index.test.mjs`), 'constraints has its test');
    for (const path of tests) assert.ok(command.split(/\s+/).includes(path), `npm test runs ${path}`);
  });

  test('lint leaves a copy with a script alone, so it stays the same as upstream', () => {
    const ignores = (eslintConfig as { ignores?: string[] }[]).flatMap((entry) => (Object.keys(entry).length === 1 ? entry.ignores ?? [] : []));
    const withScript = copies().filter((folder) => filesOf(folder).some(isScript));
    assert.ok(withScript.includes('constraints'), 'constraints has its test file');
    for (const folder of withScript) assert.ok(ignores.includes(`${SKILLS}${folder}/**`), `eslint ignores ${SKILLS}${folder}/**`);
  });

  test('fetch-ticket reads blockers from the native links, and names this repo\'s values', () => {
    const skill = read(`${SKILLS}fetch-ticket/SKILL.md`);
    assert.ok(skill.includes('dependencies/blocked_by'), 'the native blocked-by link');
    assert.ok(skill.includes('issue_dependencies_summary'), 'a blocker the session cannot see');
    assert.doesNotMatch(skill, /Blocked by:/, 'no blocker line in the body');
    assert.ok(skill.includes('a blocker named in the body is not one'), 'says the body names none');
    const closing = closingOf('fetch-ticket');
    for (const value of ['`github-tooling`', '`mode: human`', '`Parent PRD: #N`', '`type: prd`', '`constraints`', '`docs/constraints/`']) assert.ok(closing.includes(value), value);
  });

  test('pr-description names this repo\'s template, readers, records and checks', () => {
    const closing = closingOf('pr-description');
    assert.doesNotMatch(closing, /Replace each line/, 'upstream\'s placeholder lines are filled in');
    for (const value of ['.github/pull_request_template.md', 'a simplification that changes no behaviour', 'a behaviour nobody chose', 'whether behaviour changes', 'found work is an issue of its own', '`.github/governor.json`', 'this public repo', '`type: prd`', '`docs/constraints/`', '`npm run gate`', '`scripts/probe.mjs`']) assert.ok(closing.includes(value), value);
    assert.ok(closing.replace(/\s+/g, ' ').includes('`pre-push` sends a session here: step 4 for an open pull request, step 5 for a new one'), 'names both steps of pre-push that send a session here');
  });

  /** A closing section with each line wrap read as a space, and upstream's placeholder lines gone. */
  const filledIn = (folder: string) => {
    const closing = closingOf(folder);
    assert.doesNotMatch(closing, /Replace each line/, `${folder}: upstream's placeholder lines are filled in`);
    return closing.replace(/\s+/g, ' ');
  };

  test('constraints names what counts as code here and what a change to a rule takes', () => {
    const closing = filledIn('constraints');
    for (const value of ['**Code:** config, the stacks', 'the workflows', 'the Dockerfile', '`go.mod`', '`package.json`', '`.claude/rules/constraints.md`', '**Changing a constraint:**', 'an issue the owner agrees to', 'History line']) assert.ok(closing.includes(value), value);
  });

  test('constraints builds its index from the repo root, wherever the session starts', () => {
    const command = /^!`(.+)`$/m.exec(read(`${SKILLS}constraints/SKILL.md`))?.[1] ?? '';
    const elsewhere = mkdtempSync(join(tmpdir(), 'index-'));
    const out = execFileSync('bash', ['-c', command], { cwd: elsewhere, env: { PATH: process.env.PATH, CLAUDE_SKILL_DIR: fileURLToPath(new URL(`${SKILLS}constraints`, root)) }, encoding: 'utf8' });
    const files = readdirSync(new URL('docs/constraints/', root)).filter((file) => file.endsWith('.md') && file !== 'README.md');
    assert.deepEqual(out.trim().split('\n').map((line) => line.split(':Relevance:')[0]), files.sort().map((file) => `docs/constraints/${file}`));
  });

  test('pre-push names this repo\'s checks, rules, pull request check and who merges', () => {
    const closing = filledIn('pre-push');
    for (const value of ['**Checks:** `npm run gate`', 'A docs-only change still runs `npm run scan`', '**Written rules:**', '`docs/constraints/`', 'The `constraints` skill', 'History line', '**Pull request check:** the gate workflow\'s checks: `gate`, `image`, both `runner-image` builds and `soci`', 'They run on a draft too', 'Governor\'s own check comes only once the pull request is ready', '**Draft and ready:** `github-tooling` gives the two calls', 'A draft gets no review and no conflict message from governor, so set ready, before the turn ends, a pull request you set to draft, as step 4 says', 'Report a draft you left alone in a comment on the pull request (`github-tooling` gives the call), unless your last comment already says so', '**More:** No run starts on a branch here', '**Who merges:** Governor\'s PR review merges a simplification or a correction that passes. The owner merges any other, and any that changes a path on the human-only list in `.github/governor.json`']) assert.ok(closing.includes(value), value);
  });

  test('github-tooling gives the calls that pre-push\'s draft and rewrite step needs', () => {
    assert.match((read(`${SKILLS}pre-push/SKILL.md`).split('\n## Running it here\n')[0] ?? '').replace(/\s+/g, ' '), /\*\*Draft:\*\* if the pull request is already open and ready, set it to draft\./, 'upstream still has the step');
    assert.match((read(`${SKILLS}pre-push/SKILL.md`).split('\n## Running it here\n')[0] ?? '').replace(/\s+/g, ' '), /\*\*Description:\*\* if the pull request is open, run the `pr-description` skill over the final diff and update its title and body/, 'upstream still has the rewrite step');
    assert.match((read(`${SKILLS}pre-push/SKILL.md`).split('\n## Running it here\n')[0] ?? '').replace(/\s+/g, ' '), /\*\*Ready:\*\* if this session set the pull request to draft, in this run of the step or an earlier one, and has not set it back to ready since, set it back to ready\./, 'upstream still sets back to ready only a pull request this session left in draft');
    assert.match((read(`${SKILLS}pre-push/SKILL.md`).split('\n## Running it here\n')[0] ?? '').replace(/\s+/g, ' '), /Say it where § Running it here says, and in your reply\./, 'upstream still sends the notice of a draft left alone to the closing section');
    const tooling = read(`${SKILLS}github-tooling/SKILL.md`);
    for (const row of ['| `gh pr ready <n> --undo` | `gh api -X POST repos/{owner}/{repo}/pulls/<n>/ccr/convert_to_draft` |', '| `gh pr ready <n>` | `gh api -X POST repos/{owner}/{repo}/pulls/<n>/ccr/ready_for_review` |', '| `gh pr edit <n>` | `gh api -X PATCH repos/{owner}/{repo}/pulls/<n> -f title=... -F body=@<file>` |', '| `gh issue comment <n>` | `gh api repos/{owner}/{repo}/issues/<n>/comments -f body=...` |']) assert.ok(tooling.split('\n').includes(row), row);
    assert.ok(filledIn('pre-push').includes('**Draft and ready:** `github-tooling` gives the two calls'), 'the closing section points there');
  });

  test('the template asks for the Outcome the skill describes', () => {
    const outcome = read('.github/pull_request_template.md').split('## Outcome')[1]?.split('\n## ')[0] ?? '';
    for (const words of ['One sentence, two at most', 'what that buys', 'Say whether behaviour changes', 'which step of which issue']) assert.ok(outcome.includes(words), words);
  });
});
