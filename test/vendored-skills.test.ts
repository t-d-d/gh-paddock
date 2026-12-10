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
const COPIES = ['fetch-ticket', 'pr-description', 'unslop'];

type Credit = { skill?: unknown; url?: unknown };

const frontOf = (folder: string) => /^---\n([\s\S]*?)\n---\n/.exec(read(`${SKILLS}${folder}/SKILL.md`))?.[1] ?? '';
const creditsOf = (folder: string) => (yaml.load(frontOf(folder)) as { metadata?: { credits?: Credit[] } } | undefined)?.metadata?.credits ?? [];
/** The repo's own section of a copy, which closes the file. */
const closingOf = (folder: string) => {
  const parts = read(`${SKILLS}${folder}/SKILL.md`).split('\n## Running it here\n');
  assert.equal(parts.length, 2, `${folder}: one "Running it here" section`);
  return parts[1] ?? '';
};

describe('a skill copied from another repo', () => {
  test('each copy credits t-d-d/skills first, at a full commit id', () => {
    for (const folder of COPIES) {
      const first = creditsOf(folder)[0];
      assert.equal(first?.skill, folder, `${folder}: the first credit names the skill`);
      assert.match(String(first?.url), new RegExp(`^https://github\\.com/t-d-d/skills/blob/[0-9a-f]{40}/skills/${folder}/SKILL\\.md$`), `${folder}: pinned to a commit`);
    }
  });

  test('each copy says in its front matter what to read before editing it', () => {
    for (const folder of COPIES) {
      assert.match(frontOf(folder), /^ {2}# A copy\. Before editing it, read https:\/\/github\.com\/t-d-d\/skills\/blob\/main\/skills\/vendor-skills\/SKILL\.md$/m, folder);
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
    assert.doesNotMatch(skill, /`Blocked by:` line/, 'no blocker line in the body');
    const closing = closingOf('fetch-ticket');
    for (const value of ['`github-tooling`', '`mode: human`', '`Parent PRD: #N`', '`type: prd`', '`constraints`', '`docs/constraints/`']) assert.ok(closing.includes(value), value);
  });

  test('pr-description names this repo\'s template, readers, records and checks', () => {
    const closing = closingOf('pr-description');
    assert.doesNotMatch(closing, /Replace each line/, 'upstream\'s placeholder lines are filled in');
    for (const value of ['.github/pull_request_template.md', 'a simplification or a correction', 'whether behaviour changes', '`.github/governor.json`', 'this public repo', '`type: prd`', '`docs/constraints/`', '`npm run gate`', '`scripts/probe.mjs`']) assert.ok(closing.includes(value), value);
  });

  test('the template asks for the Outcome the skill describes', () => {
    assert.match(read('.github/pull_request_template.md'), /One sentence, two at most/);
  });
});
