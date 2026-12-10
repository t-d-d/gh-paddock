/**
 * A skill copied from another repo (`.claude/skills/<name>/`, with a
 * `credits` list in its `SKILL.md`). The copy is kept the same as its
 * upstream but for the section the repo owns, so a later session can update
 * it from a diff. The copy tells a session what to read before editing it,
 * beside its credits, where a session opening the file meets the line.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import yaml from 'js-yaml';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const SKILLS = '.claude/skills/';
const EXPECTED = ['constraints', 'fetch-ticket', 'pr-description', 'pre-push', 'unslop'];

type Credit = { skill?: unknown; url?: unknown };

const frontOf = (folder: string) => /^---\n([\s\S]*?)\n---\n/.exec(read(`${SKILLS}${folder}/SKILL.md`))?.[1] ?? '';
const creditsOf = (folder: string) => (yaml.load(frontOf(folder)) as { metadata?: { credits?: Credit[] } } | undefined)?.metadata?.credits ?? [];
/** Every skill with a `credits` block is a copy, whichever repo it came from. */
const copies = () => readdirSync(new URL(SKILLS, root)).filter((folder) => /^ {2}credits:$/m.test(frontOf(folder)));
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
  });

  /** A closing section with each line wrap read as a space, and upstream's placeholder lines gone. */
  const filledIn = (folder: string) => {
    const closing = closingOf(folder);
    assert.doesNotMatch(closing, /Replace each line/, `${folder}: upstream's placeholder lines are filled in`);
    return closing.replace(/\s+/g, ' ');
  };

  test('constraints names what counts as code here and what a change to a rule takes', () => {
    const closing = filledIn('constraints');
    for (const value of ['**Code:**', 'The stacks', 'the workflows', 'the Dockerfile', '`go.mod`', '`package.json`', '**Changing a constraint:**', 'an issue the owner agrees to', 'History line']) assert.ok(closing.includes(value), value);
  });

  test('constraints builds its index from the repo root, wherever the session starts', () => {
    assert.match(read(`${SKILLS}constraints/SKILL.md`), /^!`cd \$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/\.\. && grep /m);
    assert.ok(existsSync(new URL(`${SKILLS}constraints/../../../docs/constraints/README.md`, root)), 'three folders up from the skill is the repo root');
  });

  test('pre-push names this repo\'s checks, rules, pull request check and who merges', () => {
    const closing = filledIn('pre-push');
    for (const value of ['**Checks:** `npm run gate`', '**Written rules:**', '`docs/constraints/`', 'The `constraints` skill', 'History line', '**Pull request check:** `gate`', '**Who merges:**', 'Governor\'s PR review', 'the owner']) assert.ok(closing.includes(value), value);
  });

  test('the template asks for the Outcome the skill describes', () => {
    const outcome = read('.github/pull_request_template.md').split('## Outcome')[1]?.split('\n## ')[0] ?? '';
    for (const words of ['One sentence, two at most', 'what that buys', 'Say whether behaviour changes', 'which step of which issue']) assert.ok(outcome.includes(words), words);
  });
});
