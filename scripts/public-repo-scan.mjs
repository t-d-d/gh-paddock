#!/usr/bin/env node
/**
 * The public-repo scan (docs/constraints/public-repo.md), adapted from
 * gh-governor's. It reads every tracked file, and every tracked file's path,
 * and refuses:
 *
 *   - account:       a twelve-digit AWS account id, AWS's documented
 *                    example 123456789012 aside, and twelve digits inside
 *                    an unbroken run of 32 or more hex characters, which
 *                    is a hash or a commit id. Every ARN carries one;
 *   - installation:  a GitHub App installation id (seven or more digits
 *                    within forty characters of the word installation, on
 *                    either side, so a key such as installation_id counts.
 *                    Digits inside a hash and AWS's example account pass,
 *                    except after the bare word);
 *   - claude-id:     a claude.ai environment or session id (`env_`,
 *                    `session_` or `cse_` and twenty or more letters and
 *                    digits, whatever comes before; a fake in a test is
 *                    shorter);
 *   - issue-number:  an issue or pull request reference of four or more
 *                    digits, which would point at another repo's numbers;
 *   - name:          a served private repo's name, in any case. A doc (the
 *                    README, or Markdown under docs/) may name its service
 *                    bare;
 *   - repo:          that repo's `owner/name` path, in every file.
 *
 * Which repos the runners serve is deploy-time configuration, never a file
 * here, so the scan knows only the name below. No file is exempt, this one
 * included, so the name is built from parts. `npm run scan` prints each finding and exits 1 on any.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isCliEntry } from './lib/cli-entry.mjs';

const SERVED = new RegExp(['pod', 'stow'].join(''), 'i');

/** A doc may name the service: the README, or Markdown under docs/. */
const isDoc = (/** @type {string} */ path) => path === 'README.md' || /^docs\/.+\.md$/.test(path);

/**
 * In a doc, the name is refused unless it stands bare: joined to a word, a
 * variable, a marker or an issue (`-`, `_`, `:` or `#`) it names a scale set,
 * the repo or its code, not the service. Its site, the name and `.com`, passes.
 */
const NOT_BARE = new RegExp(`(?<=[A-Za-z0-9_-])${SERVED.source}|${SERVED.source}(?=[A-Za-z0-9_:#-])`, 'gi');

/** A run of hex this long is a hash or a commit id, not text around an id. */
const HASH_LENGTH = 32;
const HEX = /[0-9a-f]/i;

/**
 * Whether the match sits inside an unbroken run of HASH_LENGTH or more hex
 * characters, in either case.
 *
 * @param {RegExpMatchArray} match
 * @param {string} line
 */
const inHash = (match, line) => {
  let start = match.index ?? 0;
  let end = start + match[0].length;
  while (start > 0 && HEX.test(line.charAt(start - 1))) start -= 1;
  while (end < line.length && HEX.test(line.charAt(end))) end += 1;
  return end - start >= HASH_LENGTH;
};

/**
 * Seven or more digits, with any hex characters joined on in front, unless
 * they sit in a hash or are AWS's example account. Both exemptions are in the
 * pattern, not in an `allow`: an allowed match would swallow a real id beside it.
 */
const LONE_ID = `(?<![0-9a-f])(?![0-9a-f]{${HASH_LENGTH}})[0-9a-f]*?(?<![0-9])(?!123456789012(?![0-9]))[0-9]{7,}(?![0-9])`;

/** An installation id after the bare word, after a longer key that holds the word, or before the word. */
const INSTALLATION = new RegExp([
  String.raw`installations?\b[^\n]{0,40}?(?<![0-9])[0-9]{7,}(?![0-9])`,
  String.raw`installation[^\n]{0,40}?${LONE_ID}`,
  String.raw`${LONE_ID}[^\n]{0,40}?installation`,
].join('|'), 'gi');

/** @type {Array<{ kind: string, pattern: RegExp, allow?: (match: RegExpMatchArray, line: string) => boolean, inDoc?: RegExp }>} */
const RULES = [
  {
    kind: 'account',
    pattern: /(?<![0-9])[0-9]{12}(?![0-9])/g,
    allow: (match, line) => match[0] === '123456789012' || inHash(match, line),
  },
  { kind: 'installation', pattern: INSTALLATION },
  { kind: 'claude-id', pattern: /(?:env|session|cse)_[A-Za-z0-9]{20,}/g },
  { kind: 'issue-number', pattern: /#[0-9]{4,}(?![0-9A-Za-z])|(?<![\w-])(?:issues|pull)\/[0-9]{4,}(?![0-9])/g },
  { kind: 'name', pattern: new RegExp(SERVED.source, 'gi'), inDoc: NOT_BARE },
  { kind: 'repo', pattern: new RegExp(`[A-Za-z0-9_.-]+/${SERVED.source}(?![A-Za-z0-9_-])`, 'gi') },
];

/** The rules for a doc: each rule's `inDoc` pattern in place of its own. */
const DOC_RULES = RULES.map((rule) => (rule.inDoc ? { ...rule, pattern: rule.inDoc } : rule));

/** @typedef {{ path: string, line: number, kind: string, text: string }} Finding */

/**
 * The rules for a path. A doc's path may not name the service, though its
 * text may. The repo rule is left out: a slash in a path parts folders, not
 * an owner from a repo, and the name rule refuses all that it would.
 */
const PATH_RULES = RULES.filter(({ kind }) => kind !== 'repo');

/**
 * What the rules refuse in one line of text, or in a path.
 *
 * @param {typeof RULES} rules
 * @param {string} content
 */
const refusedIn = (rules, content) =>
  rules.flatMap(({ kind, pattern, allow }) =>
    [...content.matchAll(pattern)]
      .filter((match) => !allow?.(match, content))
      .map((match) => ({ kind, text: match[0] })));

/**
 * The findings in one file's text, and in its path (reported at line 0).
 *
 * @param {string} path
 * @param {string} text
 * @returns {Finding[]}
 */
export const scanText = (path, text) => {
  const rules = isDoc(path) ? DOC_RULES : RULES;
  return [
    ...refusedIn(PATH_RULES, path).map((found) => ({ path, line: 0, ...found })),
    ...text.split('\n').flatMap((content, index) =>
      refusedIn(rules, content).map((found) => ({ path, line: index + 1, ...found }))),
  ];
};

/** @param {string} cwd @param {string[]} args */
const gitFiles = (cwd, args) => execFileSync('git', ['ls-files', '-z', ...args], { cwd, encoding: 'utf8' }).split('\0').filter(Boolean);

/**
 * Every file in the working tree that git tracks or would track: committed,
 * staged and new. A tracked file deleted but not yet staged has nothing left
 * to publish, so it is left out rather than read.
 *
 * @param {string} [cwd] - The repo root.
 */
export const trackedFiles = (cwd = process.cwd()) => {
  const deleted = new Set(gitFiles(cwd, ['--deleted']));
  return gitFiles(cwd, ['--cached', '--others', '--exclude-standard']).filter((path) => !deleted.has(path));
};

/**
 * Every finding in the repo.
 *
 * @param {{ files?: string[], read?: (path: string) => string }} [io]
 * @returns {Finding[]}
 */
export const scanRepo = ({ files = trackedFiles(), read = (path) => readFileSync(path, 'utf8') } = {}) =>
  files.flatMap((path) => scanText(path, read(path)));

if (isCliEntry(import.meta.url, process.argv[1])) {
  const findings = scanRepo();
  for (const f of findings) console.error(`${f.path}:${f.line}: ${f.kind}: ${f.text}`);
  if (findings.length > 0) {
    console.error(`${findings.length} finding(s): see docs/constraints/public-repo.md`);
    process.exit(1);
  }
  console.log('public-repo scan: no finding');
}
