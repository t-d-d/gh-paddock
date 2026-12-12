/**
 * The runner image's entrypoint, written inline in runner/Dockerfile
 * (docs/constraints/runner-image.md). It runs a runner for each config the
 * task is handed: the first from the task's parameter, each later one from
 * the presigned URL that came beside it. These tests run the script itself
 * with bash, against a fake run.sh and a config URL served on 127.0.0.1.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REPO_ROOT } from './helpers/cfn.ts';

const dockerfile = readFileSync(resolve(REPO_ROOT, 'runner/Dockerfile'), 'utf-8');
const inline = /^RUN cat > (\S+) <<'PADDOCK_ENTRYPOINT'\n([\s\S]*?)\nPADDOCK_ENTRYPOINT$/m.exec(dockerfile);
const entrypointPath = inline?.[1] ?? '';
const entrypoint = inline?.[2] ?? '';

// The fake runner logs the config it was given and what it finds of the
// last job, then plays a job: a checkout, temporary files and caches.
const fakeRun = `#!/bin/bash
set -eu
echo "run $ACTIONS_RUNNER_INPUT_JITCONFIG" >> "$FAKE_LOG"
# FAKE_HOLD plays a job that runs that long, in a process named as the
# runner's job process is; FAKE_IDLE a runner registered with no job yet.
# GitHub's image sets RUNNER_MANUALLY_TRAP_SIG, so its run.sh starts the
# runner as a job of its own and answers a TERM by sending SIGINT to the
# runner's process group, then waits for the runner to leave. The fake
# does the same, and its runner, sleep, keeps the SIGINT handling it
# inherits: a runner started with SIGINT ignored never leaves.
set -m
stopped=""
pid=""
trap 'stopped=1; echo "term" >> "$FAKE_LOG"; [ -z "$pid" ] || kill -INT -- "-$pid" 2>/dev/null || true' TERM
if [ -n "\${FAKE_HOLD:-}" ]; then
  (exec -a Runner.Worker sleep "$FAKE_HOLD") & pid=$!
elif [ -n "\${FAKE_IDLE:-}" ]; then
  sleep "$FAKE_IDLE" & pid=$!
fi
if [ -n "$pid" ]; then
  # A TERM that came before pid was set found no runner to stop: stop it now.
  [ -z "$stopped" ] || kill -INT -- "-$pid" 2>/dev/null || true
  wait "$pid" || true
  if [ -n "$stopped" ]; then
    wait "$pid" 2>/dev/null || true
    echo "left" >> "$FAKE_LOG"
    exit 143
  fi
elif [ -n "$stopped" ]; then
  exit 143
fi
for f in _work/widgets/widgets/checkout.txt _work/_temp/temp.txt _work/_actions/a/action.yml tmp/job.txt \\
         _work/_tool/node/cached .npm/cached go/pkg/mod/cached .runner; do
  if [ -e "$FAKE_ROOT/home/$f" ] || [ -e "$FAKE_ROOT/$f" ]; then echo "  sees $f" >> "$FAKE_LOG"; fi
done
if env | grep -v '^FAKE_' | grep -q -e PADDOCK_CONFIG -e "$FAKE_URL_HOST"; then echo "  sees the URL" >> "$FAKE_LOG"; fi
mkdir -p "$HOME/_work/widgets/widgets" "$HOME/_work/_temp" "$HOME/_work/_actions/a" "$HOME/_work/_tool/node" "$HOME/.npm" "$HOME/go/pkg/mod"
touch "$HOME/_work/widgets/widgets/checkout.txt" "$HOME/_work/_temp/temp.txt" "$HOME/_work/_actions/a/action.yml" "$TMPDIR/job.txt"
touch "$HOME/_work/_tool/node/cached" "$HOME/.npm/cached" "$HOME/go/pkg/mod/cached" "$HOME/.runner"
echo "end" >> "$FAKE_LOG"
exit "\${FAKE_EXIT:-0}"
`;

type Reply = { status: number; body?: unknown; delay?: number };

/** A config URL that answers with `replies` in turn, then the last forever. */
class ConfigURL {
  server: Server;
  replies: Reply[] = [];
  log = '';
  requests: string[] = [];
  polled: number[] = [];
  constructor() {
    this.server = createServer((req, res) => {
      this.requests.push(req.url ?? '');
      this.polled.push(Date.now());
      if (this.log) appendFileSync(this.log, 'poll\n');
      const reply = this.replies.length > 1 ? this.replies.shift()! : this.replies[0] ?? { status: 404 };
      res.statusCode = reply.status;
      setTimeout(() => res.end(reply.body === undefined ? '' : JSON.stringify(reply.body)), reply.delay ?? 0);
    });
  }
  get host() {
    const addr = this.server.address();
    return typeof addr === 'object' && addr ? `127.0.0.1:${addr.port}` : '';
  }
  get url() {
    return `http://${this.host}/configs/5/paddock-first?X-Amz-Signature=abc`;
  }
}

type Run = { code: number | null; log: string[]; out: string[]; seconds: number; ended: number; root: string };

// The probe's python3, which prints the Landlock result and then the
// ptrace result, a line each. No test depends on the kernel it runs on, so
// each puts a fake python3 and a fake uname first on PATH. 'real' leaves
// the machine's python3 and uname in place; 'missing' takes python3 off PATH.
type Probe = 'fake' | 'fails' | 'slow' | 'missing' | 'real';
const fakeUname = '#!/bin/bash\n[ "${1:-}" = -r ] && echo 6.1.0-fake || echo Linux\n';
const fakePython: Record<string, string> = {
  fake: '#!/bin/bash\necho "abi 4"\necho "refused: EPERM"\n',
  fails: '#!/bin/bash\nexit 1\n',
  slow: '#!/bin/bash\nexec sleep 10\n',
};

/**
 * A directory of links to the commands the entrypoint and the fake run.sh
 * call, without python3. They come from the system's own directories, not
 * the inherited PATH, which can put a wrapper first.
 */
function pathWithoutPython(dir: string): string {
  mkdirSync(dir);
  const dirs = ['/usr/bin', '/bin', '/usr/local/bin'];
  for (const cmd of ['bash', 'cat', 'curl', 'env', 'find', 'grep', 'jq', 'mkdir', 'mktemp', 'rm', 'sed', 'sleep', 'sudo', 'timeout', 'touch', 'uname']) {
    const found = dirs.map((d) => join(d, cmd)).find((f) => existsSync(f));
    if (found) symlinkSync(found, join(dir, cmd));
    else if (cmd !== 'sudo') throw new Error(`no ${cmd} in ${dirs.join(' or ')}`);
  }
  return dir;
}

async function runEntrypoint(url: ConfigURL, replies: Reply[], opts: { wait?: number; exit?: number; term?: 'job' | 'wait'; hold?: number; idle?: number; probe?: Probe } = {}): Promise<Run> {
  const root = mkdtempSync(join(tmpdir(), 'paddock-entrypoint-'));
  const home = join(root, 'home');
  mkdirSync(join(root, 'tmp'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'run.sh'), fakeRun, { mode: 0o755 });
  const probe = opts.probe ?? 'fake';
  const bin = join(root, 'bin');
  mkdirSync(bin);
  if (probe !== 'real') writeFileSync(join(bin, 'uname'), fakeUname, { mode: 0o755 });
  if (fakePython[probe]) writeFileSync(join(bin, 'python3'), fakePython[probe], { mode: 0o755 });
  const rest = probe === 'missing' ? pathWithoutPython(join(root, 'sys')) : process.env.PATH ?? '/usr/bin:/bin';
  const script = join(root, 'entrypoint.sh');
  writeFileSync(script, entrypoint, { mode: 0o755 });
  const log = join(root, 'log');
  writeFileSync(log, '');
  url.replies = replies;
  url.log = log;
  url.requests = [];
  url.polled = [];
  const started = Date.now();
  let out = '';
  const code = await new Promise<number | null>((done) => {
    const child = spawn('bash', [script], {
      cwd: home,
      stdio: ['ignore', 'pipe', 'ignore'],
      // An explicit environment: no proxy reaches the local URL.
      env: {
        PATH: `${bin}:${rest}`,
        HOME: home,
        TMPDIR: join(root, 'tmp'),
        FAKE_LOG: log,
        FAKE_ROOT: root,
        FAKE_URL_HOST: url.host,
        FAKE_EXIT: String(opts.exit ?? 0),
        FAKE_HOLD: opts.hold ? String(opts.hold) : '',
        FAKE_IDLE: opts.idle ? String(opts.idle) : '',
        PADDOCK_CONFIG_WAIT: String(opts.wait ?? 2),
        PADDOCK_CONFIG: JSON.stringify({ runner: 'paddock-first', jitconfig: 'jit-first', url: url.url }),
      },
    });
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('close', (c) => done(c));
    // ECS stops a task with SIGTERM to its first process: send it once the
    // runner is running its job, or once the task is waiting for a config.
    if (opts.term) {
      const mark = opts.term === 'job' ? 'run jit-first' : 'poll';
      const poll = setInterval(() => {
        if (readFileSync(log, 'utf-8').includes(mark)) {
          clearInterval(poll);
          setTimeout(() => child.kill('SIGTERM'), 200);
        }
      }, 50);
      child.on('exit', () => clearInterval(poll));
    }
  });
  const ended = Date.now();
  const result = { code, log: readFileSync(log, 'utf-8').split('\n').filter(Boolean), out: out.split('\n').filter(Boolean), seconds: (ended - started) / 1000, ended, root };
  rmSync(root, { recursive: true, force: true });
  return result;
}

const runs = (r: Run) => r.log.filter((l) => l.startsWith('run '));
const config = (runner: string) => ({ status: 200, body: { runner, jitconfig: `jit-${runner}` } });

describe('the runner image\'s entrypoint', () => {
  const url = new ConfigURL();
  before(() => new Promise<void>((done) => url.server.listen(0, '127.0.0.1', done)));
  after(() => new Promise<void>((done) => url.server.close(() => done())));

  test('is written inline in the Dockerfile, which starts it', () => {
    assert.ok(entrypoint.startsWith('#!/bin/bash\n'), 'no inline entrypoint in runner/Dockerfile');
    assert.match(dockerfile, new RegExp(`^RUN chmod 755 ${entrypointPath}$`, 'm'));
    assert.match(dockerfile, new RegExp(`^CMD \\["${entrypointPath}"\\]$`, 'm'));
  });

  test('runs the first config, then a new one that comes while it waits, then exits when none comes', async () => {
    // The entrypoint counts its wait in whole seconds, so a wait of 5 can
    // end just over 4 seconds in. The second config comes on the second
    // poll, a slow reply and a second's sleep after the first, so a runner
    // could stall for 2 more seconds before the wait ends too soon. The
    // first reply is held a second, so a second poll that comes late must
    // still land inside the wait.
    const r = await runEntrypoint(url, [{ status: 404, delay: 1000 }, config('paddock-second'), { status: 404 }], { wait: 5 });
    assert.equal(r.code, 0);
    assert.deepEqual(runs(r), ['run jit-first', 'run jit-paddock-second']);
    // Time the wait after the last job alone: from the poll that brought
    // the second config to the exit.
    const lastWait = (r.ended - (url.polled[1] ?? r.ended)) / 1000;
    assert.ok(lastWait >= 4, `it waited ${lastWait}s for a config after the last job`);
  });

  test('exits once no config comes in its wait', async () => {
    const r = await runEntrypoint(url, [{ status: 404 }], { wait: 1 });
    assert.equal(r.code, 0);
    assert.deepEqual(runs(r), ['run jit-first']);
    assert.ok(r.seconds < 6, `waited ${r.seconds}s`);
  });

  test('polls its URL once after each job, however short its wait', async () => {
    // Bash counts the wait in whole seconds, so a short wait can run out
    // before the first poll. A wait of 0 has always run out: the poll must
    // still come.
    const r = await runEntrypoint(url, [config('paddock-second'), { status: 404 }], { wait: 0 });
    assert.equal(r.code, 0);
    assert.deepEqual(runs(r), ['run jit-first', 'run jit-paddock-second']);
    assert.equal(url.requests.length, 2, `it polled ${url.requests.length} times after 2 jobs`);
  });

  test('exits at once when its URL is refused', async () => {
    const r = await runEntrypoint(url, [{ status: 403 }], { wait: 30 });
    assert.equal(r.code, 0);
    assert.deepEqual(runs(r), ['run jit-first']);
    assert.ok(r.seconds < 10, `waited ${r.seconds}s after a refusal`);
  });

  test('treats a config with no just-in-time config as none, and runs nothing for it', async () => {
    const r = await runEntrypoint(url, [{ status: 200, body: { runner: 'paddock-second' } }], { wait: 1 });
    assert.equal(r.code, 0);
    assert.deepEqual(runs(r), ['run jit-first']);
  });

  test('keeps waiting through a network failure or a server error', async () => {
    const r = await runEntrypoint(url, [{ status: 500 }, { status: 503 }, config('paddock-second'), { status: 404 }], { wait: 6 });
    assert.deepEqual(runs(r), ['run jit-first', 'run jit-paddock-second']);
  });
});

describe('fitness: a task wipes the last job\'s checkout and temporary files and keeps the caches (pool-per-repo.md)', () => {
  const url = new ConfigURL();
  before(() => new Promise<void>((done) => url.server.listen(0, '127.0.0.1', done)));
  after(() => new Promise<void>((done) => url.server.close(() => done())));

  test('the second job finds none of the first job\'s checkout or temporary files, and finds the kept caches', async () => {
    const r = await runEntrypoint(url, [config('paddock-second'), { status: 404 }]);
    const second = r.log.slice(r.log.indexOf('run jit-paddock-second') + 1);
    const seen = second.slice(0, second.indexOf('end'));
    assert.deepEqual(seen, ['  sees _work/_tool/node/cached', '  sees .npm/cached', '  sees go/pkg/mod/cached']);
  });
});

describe('fitness: the entrypoint reads later configs only through its URL, and runs none twice (runner-isolation.md)', () => {
  const url = new ConfigURL();
  before(() => new Promise<void>((done) => url.server.listen(0, '127.0.0.1', done)));
  after(() => new Promise<void>((done) => url.server.close(() => done())));

  test('it reads only the URL from its first config, and no runner sees the URL', async () => {
    const r = await runEntrypoint(url, [config('paddock-second'), { status: 404 }]);
    assert.ok(r.log.every((l) => l !== '  sees the URL'), r.log.join('\n'));
    assert.ok(url.requests.length > 0);
    for (const req of url.requests) assert.equal(req, '/configs/5/paddock-first?X-Amz-Signature=abc');
  });

  test('a config it has run counts as none: the first config served back is never run again', async () => {
    const r = await runEntrypoint(url, [config('paddock-first')], { wait: 1 });
    assert.equal(r.code, 0);
    assert.deepEqual(runs(r), ['run jit-first']);
  });

  test('a later config served again is not run again', async () => {
    const r = await runEntrypoint(url, [config('paddock-second')], { wait: 1 });
    assert.deepEqual(runs(r), ['run jit-first', 'run jit-paddock-second']);
  });
});

describe('fitness: a task exits only with no runner registered (remove-then-terminate.md)', () => {
  const url = new ConfigURL();
  before(() => new Promise<void>((done) => url.server.listen(0, '127.0.0.1', done)));
  after(() => new Promise<void>((done) => url.server.close(() => done())));

  test('it asks for a config only once the runner has finished its job and left', async () => {
    const r = await runEntrypoint(url, [config('paddock-second'), { status: 404 }], { wait: 1 });
    const events = r.log.filter((l) => !l.startsWith('  '));
    const firstPoll = events.indexOf('poll');
    assert.deepEqual(events.slice(0, firstPoll), ['run jit-first', 'end']);
    const second = events.indexOf('run jit-paddock-second');
    assert.equal(events.slice(second).indexOf('end'), 1, events.join(' '));
  });

  test('a stop is held back from a runner whose job is running: the job finishes, and the task exits with no wait for another config', async () => {
    const r = await runEntrypoint(url, [config('paddock-second')], { term: 'job', hold: 2 });
    assert.ok(!r.log.includes('term'), `the runner was told to stop: ${r.log.join(' | ')}`);
    assert.ok(r.log.includes('end'), `the job did not finish: ${r.log.join(' | ')}`);
    assert.equal(r.code, 143);
    assert.deepEqual(runs(r), ['run jit-first']);
    assert.equal(url.requests.length, 0);
  });

  test('a stop passes to a runner that has no job yet, and the task exits once it has left', async () => {
    // A job process elsewhere on the machine, as on a CI runner, is not
    // this task's runner's job.
    const decoy = spawn('sleep', ['30'], { argv0: 'Runner.Worker', stdio: 'ignore' });
    const r = await runEntrypoint(url, [config('paddock-second')], { term: 'job', idle: 30 }).finally(() => decoy.kill());
    assert.ok(r.log.includes('term'), `the idle runner was not told to stop: ${r.log.join(' | ')}`);
    assert.ok(r.log.includes('left'), `the idle runner did not leave: ${r.log.join(' | ')}`);
    assert.equal(r.code, 143);
    assert.ok(r.seconds < 10, `took ${r.seconds}s to stop`);
    assert.equal(url.requests.length, 0);
  });

  test('a stop ends a waiting task at once', async () => {
    const r = await runEntrypoint(url, [{ status: 404 }], { term: 'wait', wait: 30 });
    assert.equal(r.code, 143);
    assert.deepEqual(runs(r), ['run jit-first']);
    assert.ok(r.seconds < 10, `a waiting task took ${r.seconds}s to stop`);
  });

  test('a runner that fails ends the task, with no wait for another config', async () => {
    const r = await runEntrypoint(url, [config('paddock-second')], { exit: 3 });
    assert.equal(r.code, 3);
    assert.deepEqual(runs(r), ['run jit-first']);
    assert.equal(url.requests.length, 0);
  });
});

describe('the entrypoint logs its host\'s kernel, and whether it can use Landlock and ptrace', () => {
  const url = new ConfigURL();
  before(() => new Promise<void>((done) => url.server.listen(0, '127.0.0.1', done)));
  after(() => new Promise<void>((done) => url.server.close(() => done())));

  const kernel = (r: Run) => r.out.filter((l) => l.startsWith('paddock: host kernel'));
  const firstStart = (r: Run) => r.out.findIndex((l) => l.startsWith('paddock: starting runner'));

  test('prints the line once, before its first runner starts, with the kernel release and the probe\'s two results', async () => {
    const r = await runEntrypoint(url, [{ status: 404 }], { wait: 0 });
    assert.equal(r.code, 0);
    assert.deepEqual(kernel(r), ['paddock: host kernel 6.1.0-fake, landlock abi 4, ptrace refused: EPERM']);
    assert.ok(r.out.indexOf(kernel(r)[0]!) < firstStart(r), r.out.join('\n'));
  });

  test('prints it once for a task handed two configs', async () => {
    const r = await runEntrypoint(url, [config('paddock-second'), { status: 404 }], { wait: 0 });
    assert.deepEqual(runs(r), ['run jit-first', 'run jit-paddock-second']);
    assert.equal(kernel(r).length, 1, r.out.join('\n'));
  });

  for (const probe of ['fails', 'missing'] as const) {
    test(`reads unknown for both where python3 ${probe === 'fails' ? 'exits 1' : 'is missing'}, and still starts the runner`, async () => {
      const r = await runEntrypoint(url, [{ status: 404 }], { wait: 0, probe });
      assert.equal(r.code, 0);
      assert.deepEqual(kernel(r), ['paddock: host kernel 6.1.0-fake, landlock unknown, ptrace unknown']);
      assert.deepEqual(runs(r), ['run jit-first']);
    });
  }

  test('reads unknown for both where the probe outlasts its two seconds, and starts the runner within a few seconds', async () => {
    const r = await runEntrypoint(url, [{ status: 404 }], { wait: 0, probe: 'slow' });
    assert.equal(r.code, 0);
    assert.deepEqual(kernel(r), ['paddock: host kernel 6.1.0-fake, landlock unknown, ptrace unknown']);
    assert.deepEqual(runs(r), ['run jit-first']);
    assert.ok(r.seconds < 6, `the task took ${r.seconds}s`);
  });

  const hasPython = (process.env.PATH ?? '').split(':').some((d) => d && existsSync(join(d, 'python3')));
  test('the image\'s own probe, run by this machine\'s python3, measures both and prints nothing else', { skip: !hasPython && 'no python3 on this machine' }, async () => {
    // What the kernel answers is not checked, only that the probe got an
    // answer and that the line holds the release and the two results alone.
    const r = await runEntrypoint(url, [{ status: 404 }], { wait: 0, probe: 'real' });
    assert.equal(kernel(r).length, 1, r.out.join('\n'));
    assert.match(kernel(r)[0]!, /^paddock: host kernel \S+, landlock (abi \d+|none: E[A-Z0-9]+), ptrace (allowed|refused: E[A-Z0-9]+)$/);
  });
});
