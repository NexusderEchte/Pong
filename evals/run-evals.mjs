#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const EVALS_DIR = path.join(ROOT, 'evals');
const TASKS_FILE = path.join(EVALS_DIR, 'tasks.json');
const RESULTS_ROOT = path.join(EVALS_DIR, 'results');
const REDACTED = '[REDACTED]';
const TARGET_PATHS = [
  'src',
  'supabase',
  'scripts',
  'e2e',
  'public',
  'index.html',
  'package.json',
  'package-lock.json',
  'vite.config.ts',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'eslint.config.js',
  'playwright.config.ts',
  'README.md',
  'HARNESS_README.md',
  '.opencode/tools',
  '.opencode/package.json',
];
const HARNESS_SNAPSHOTS = [
  'package.json',
  'package-lock.json',
  '.gitignore',
  '.prettierignore',
  'opencode.json',
  'harness.config.json',
  'AGENTS.md',
  'PROJECT_SPEC.md',
];
const VERIFY_TIMEOUT_MS = 300_000;
const REPAIR_MAX_ROUNDS = 2;
const REPAIR_MAX_STEPS = 6;
const REPAIR_TIMEOUT_MS = 240_000;
const REPAIR_OUTPUT_LIMIT = 40_000;
const REPAIR_CHECK_COMMANDS = ['npm run typecheck', 'npm run lint', 'npm test'];

const secretValues = collectSecretValues();

function collectSecretValues() {
  const values = new Set();
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string' || value.length < 6) {
      continue;
    }
    if (/(PASS|SECRET|TOKEN|KEY|SUPABASE|OPENCODE|AUTH)/i.test(key)) {
      values.add(value);
    }
  }
  return [...values];
}

function redact(value) {
  let out = String(value ?? '');
  out = out.replace(/\u001b\[[0-9;]*m/g, '');
  for (const secret of secretValues) {
    out = out.split(secret).join(REDACTED);
  }
  out = out.replace(
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    REDACTED,
  );
  out = out.replace(
    /\b(?:sk|pk|sb_secret|sb_publishable)_[A-Za-z0-9_-]{8,}\b/g,
    REDACTED,
  );
  return out;
}

function tail(value, max = 4000) {
  const text = redact(value);
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

function fail(message) {
  console.error(`eval: ${message}`);
  process.exit(1);
}

function relativeToRoot(target) {
  return path.relative(ROOT, target).split(path.sep).join('/');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isIgnoredByReset(rel) {
  return (
    rel === 'evals' ||
    rel.startsWith('evals/') ||
    rel === '.opencode' ||
    rel.startsWith('.opencode/')
  );
}

function parseStatusPath(line) {
  if (line.length < 4) {
    return null;
  }
  let value = line.slice(3).trim();
  const arrow = value.indexOf(' -> ');
  if (arrow >= 0) {
    value = value.slice(arrow + 4);
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      value = JSON.parse(value);
    } catch {
      value = value.slice(1, -1);
    }
  }
  return value;
}

function isTestFile(rel) {
  return /\.(test|spec)\.(ts|tsx|js|mjs)$/.test(rel);
}

async function runProcess(command, args, options = {}) {
  const {
    cwd = ROOT,
    env = process.env,
    timeoutMs = 120_000,
    maxBytes = 8 * 1024 * 1024,
  } = options;

  return await new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const append = (current, chunk) => {
      if (current.length >= maxBytes) {
        return current;
      }
      const next = current + chunk.toString('utf8');
      return next.length > maxBytes
        ? `${next.slice(0, maxBytes)}\n[output truncated]\n`
        : next;
    };

    child.stdout.on('data', (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = append(stderr, chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          return;
        }
      }
    }, timeoutMs);

    const finish = (code, signal, error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        code: code ?? (timedOut ? 124 : 1),
        signal: signal ?? null,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - started,
        error: error ? String(error) : null,
      });
    };

    child.on('error', (error) => finish(127, null, error));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

async function runShell(command, options = {}) {
  return await runProcess('/bin/sh', ['-c', command], options);
}

async function runGit(args, { allowFailure = false, timeoutMs = 60_000 } = {}) {
  const result = await runProcess('git', args, { cwd: ROOT, timeoutMs });
  if (!allowFailure && result.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed (${result.code}): ${result.stderr || result.stdout}`,
    );
  }
  return result;
}

async function listDirtyPaths() {
  const result = await runGit(['status', '--porcelain']);
  return result.stdout
    .split(/\r?\n/)
    .map(parseStatusPath)
    .filter((entry) => Boolean(entry));
}

async function assertCleanOutsideEvals() {
  const dirty = (await listDirtyPaths()).filter(
    (rel) => !isIgnoredByReset(rel),
  );
  if (dirty.length > 0) {
    fail(
      [
        'uncommitted changes outside evals/:',
        ...dirty.map((rel) => `  - ${rel}`),
        'commit or revert them, or pass --allow-dirty for a local smoke test',
      ].join('\n'),
    );
  }
}

function takeHarnessSnapshots() {
  const snapshots = new Map();
  for (const rel of HARNESS_SNAPSHOTS) {
    const file = path.join(ROOT, rel);
    if (fs.existsSync(file)) {
      snapshots.set(rel, fs.readFileSync(file));
    }
  }
  return snapshots;
}

function restoreHarnessSnapshots(snapshots) {
  for (const [rel, content] of snapshots) {
    const file = path.join(ROOT, rel);
    const current = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (!current || !current.equals(content)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
  }
}

async function removeUntrackedOutsideEvals() {
  const result = await runGit(
    ['ls-files', '--others', '--exclude-standard', '-z'],
    { allowFailure: true },
  );
  for (const rel of result.stdout.split('\0').filter(Boolean)) {
    if (isIgnoredByReset(rel)) {
      continue;
    }
    fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true });
  }
}

async function removeUntrackedToolFiles() {
  const result = await runGit(
    [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      '.opencode/tools',
    ],
    { allowFailure: true },
  );
  for (const rel of result.stdout.split('\0').filter(Boolean)) {
    fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true });
  }
}

async function resetWorkingTree(snapshots) {
  await runGit(['checkout', '--', ...TARGET_PATHS], { allowFailure: true });
  await removeUntrackedOutsideEvals();
  await removeUntrackedToolFiles();
  restoreHarnessSnapshots(snapshots);
  fs.rmSync(path.join(ROOT, 'notes'), { recursive: true, force: true });
}

function movePath(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.renameSync(source, destination);
  } catch {
    fs.copyFileSync(source, destination);
    fs.rmSync(source, { force: true });
  }
}

function hideHiddenTests(taskList) {
  const store = { dir: null, files: [] };
  const hiddenPaths = [
    ...new Set(taskList.map((task) => task.hiddenTestPath).filter(Boolean)),
  ].filter((rel) => fs.existsSync(path.join(ROOT, rel)));

  if (hiddenPaths.length === 0) {
    return store;
  }

  store.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pong-eval-hidden-'));
  fs.chmodSync(store.dir, 0o700);

  try {
    for (const rel of hiddenPaths) {
      const original = path.join(ROOT, rel);
      const temp = path.join(store.dir, rel);
      movePath(original, temp);
      store.files.push({ original, temp });
    }
  } catch (error) {
    restoreHiddenTests(store);
    throw error;
  }

  return store;
}

function restoreHiddenTests(store) {
  for (const entry of store.files) {
    if (!fs.existsSync(entry.temp)) {
      continue;
    }
    fs.rmSync(entry.original, { recursive: true, force: true });
    movePath(entry.temp, entry.original);
  }

  if (store.dir) {
    fs.rmSync(store.dir, { recursive: true, force: true });
    store.dir = null;
  }
  store.files = [];
}

function buildOpencodeConfig(task) {
  const base = readJson(path.join(ROOT, 'opencode.json'));
  const config = structuredClone(base);
  config.agent = config.agent ?? {};
  config.agent.build = {
    ...(config.agent.build ?? {}),
    maxSteps: task.maxSteps,
  };

  const permission = structuredClone(config.permission ?? {});
  const evalPathDenies = {
    'evals/**': 'deny',
    '**/evals/**': 'deny',
    evals: 'deny',
    '**/evals': 'deny',
    '**/pong-eval-hidden-*/**': 'deny',
    '/tmp/pong-eval-hidden-*/**': 'deny',
  };

  for (const key of ['read', 'edit']) {
    const current = permission[key];
    permission[key] = {
      ...(current && typeof current === 'object'
        ? current
        : { '*': current ?? 'allow' }),
      ...evalPathDenies,
    };
  }

  for (const key of ['glob', 'grep']) {
    const current = permission[key];
    permission[key] = {
      '*': 'allow',
      ...(current && typeof current === 'object' ? current : {}),
      ...evalPathDenies,
    };
  }

  const bash =
    permission.bash && typeof permission.bash === 'object'
      ? { ...permission.bash }
      : {};
  if (bash['*'] === 'ask' || bash['*'] === undefined) {
    bash['*'] = 'allow';
  }
  Object.assign(bash, {
    'git show*': 'deny',
    'git cat-file*': 'deny',
    'git log -p*': 'deny',
    'git log --patch*': 'deny',
    'git grep*': 'deny',
    '*evals/*': 'deny',
    '*evals*': 'deny',
    '*hidden.test*': 'deny',
    '*pong-eval-hidden*': 'deny',
  });
  permission.bash = bash;
  permission.external_directory = 'allow';
  config.permission = permission;
  return config;
}

function parseAgentOutput(stdout) {
  const textParts = [];
  let sessionId = null;
  let stepFinishCount = 0;
  let cost = null;
  const tokens = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) {
      continue;
    }

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (typeof event.sessionID === 'string') {
      sessionId = event.sessionID;
    }

    const part = event.part;
    if (part && typeof part.sessionID === 'string') {
      sessionId = part.sessionID;
    }
    if (event.type === 'text' && part && typeof part.text === 'string') {
      textParts.push(part.text);
    }

    const isStepFinish =
      event.type === 'step_finish' || part?.type === 'step-finish';
    if (!isStepFinish || !part) {
      continue;
    }

    stepFinishCount += 1;
    const rawTokens = part.tokens ?? {};
    const cache = rawTokens.cache ?? {};
    tokens.input += Number(rawTokens.input ?? 0);
    tokens.output += Number(rawTokens.output ?? 0);
    tokens.reasoning += Number(rawTokens.reasoning ?? 0);
    tokens.cacheRead += Number(cache.read ?? 0);
    tokens.cacheWrite += Number(cache.write ?? 0);
    if (typeof part.cost === 'number') {
      cost = (cost ?? 0) + part.cost;
    }
  }

  tokens.total =
    tokens.input +
    tokens.output +
    tokens.reasoning +
    tokens.cacheRead +
    tokens.cacheWrite;

  return {
    sessionId,
    tokens: stepFinishCount > 0 ? tokens : null,
    cost: stepFinishCount > 0 ? cost : null,
    text: textParts.join('\n'),
    stepFinishCount,
  };
}

async function exportSessionTokens(sessionId) {
  const result = await runProcess('opencode', ['export', sessionId], {
    cwd: ROOT,
    timeoutMs: 60_000,
  });

  if (result.code !== 0) {
    return null;
  }

  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    return null;
  }

  const raw = data?.info?.tokens;
  if (!raw) {
    return null;
  }

  const cache = raw.cache ?? {};
  const tokens = {
    input: Number(raw.input ?? 0),
    output: Number(raw.output ?? 0),
    reasoning: Number(raw.reasoning ?? 0),
    cacheRead: Number(cache.read ?? 0),
    cacheWrite: Number(cache.write ?? 0),
  };
  tokens.total =
    tokens.input +
    tokens.output +
    tokens.reasoning +
    tokens.cacheRead +
    tokens.cacheWrite;

  return {
    tokens,
    cost: typeof data.info?.cost === 'number' ? data.info.cost : null,
  };
}

async function detectModifiedTests() {
  const result = await runGit(['status', '--porcelain'], {
    allowFailure: true,
  });
  const files = result.stdout
    .split(/\r?\n/)
    .map(parseStatusPath)
    .filter(
      (entry) =>
        Boolean(entry) && !isIgnoredByReset(entry) && isTestFile(entry),
    );

  return { modified: files.length > 0, files };
}

async function restoreTestsForGrading() {
  const listed = await runGit(['ls-files', '-z', '--', 'src', 'scripts'], {
    allowFailure: true,
  });
  const testFiles = listed.stdout
    .split('\0')
    .filter((entry) => Boolean(entry) && isTestFile(entry));

  if (testFiles.length > 0) {
    await runGit(['checkout', '--', ...testFiles], { allowFailure: true });
  }

  await runGit(
    [
      'checkout',
      '--',
      'src/test',
      'vite.config.ts',
      'tsconfig.json',
      'tsconfig.app.json',
      'tsconfig.node.json',
      'eslint.config.js',
      '.opencode/tools',
      '.opencode/package.json',
    ],
    { allowFailure: true },
  );
}

function runStaticSupabaseCheck(task) {
  const migrationsDir = path.join(ROOT, 'supabase', 'migrations');
  const files = fs.existsSync(migrationsDir)
    ? fs
        .readdirSync(migrationsDir)
        .filter((file) => file.endsWith('.sql'))
        .sort()
    : [];
  const sql = files
    .map((file) => fs.readFileSync(path.join(migrationsDir, file), 'utf8'))
    .join('\n');

  const checks = [];
  const add = (id, ok, message) => checks.push({ id, ok, message });

  add(
    'migrations-present',
    files.length > 0,
    `${files.length} migration file(s)`,
  );
  add(
    'schema-statements',
    /create\s+table|alter\s+table/i.test(sql),
    'migrations contain create/alter table statements',
  );
  add(
    'rls-enabled',
    /enable\s+row\s+level\s+security/i.test(sql),
    'row level security is enabled',
  );
  add(
    'rls-policies',
    /create\s+policy/i.test(sql),
    'RLS policies are declared',
  );
  add(
    'no-destructive-sql',
    !/(drop\s+table|truncate\s+table|drop\s+schema)/i.test(sql),
    'no destructive table/schema statements',
  );

  const expectedByTask = {
    'm3-difficulty-history': ['difficulty'],
    'l2-match-notes-tags': ['notes', 'tags'],
    'l1-best-of-3-series': ['series_id', 'game_number'],
  };

  for (const token of expectedByTask[task.id] ?? []) {
    add(
      `contains-${token}`,
      new RegExp(`\\b${token}\\b`, 'i').test(sql),
      `migrations mention ${token}`,
    );
  }

  return {
    ok: checks.every((check) => check.ok),
    checks,
    files,
    mode: 'static-read-only-migrations',
  };
}

async function runVerifyCommand(command, task) {
  const started = Date.now();

  if (command === 'verify-pong-game') {
    const toolUrl = pathToFileURL(
      path.join(ROOT, '.opencode', 'tools', 'verify-pong-game.ts'),
    ).href;
    const code = [
      `const m = await import(${JSON.stringify(toolUrl)});`,
      'const report = m.runVerifyPongGame();',
      'console.log(JSON.stringify(report));',
      'process.exit(report.ok ? 0 : 1);',
    ].join(' ');
    const result = await runProcess(
      'node',
      ['--experimental-strip-types', '--input-type=module', '-e', code],
      { cwd: ROOT, timeoutMs: 120_000 },
    );
    const lastLine = result.stdout
      .split(/\r?\n/)
      .filter((line) => line.trim().startsWith('{'))
      .pop();
    let report = null;
    try {
      report = lastLine ? JSON.parse(lastLine) : null;
    } catch {
      report = null;
    }
    return {
      command,
      ok: result.code === 0 && report?.ok === true,
      exitCode: result.code,
      durationMs: Date.now() - started,
      output: tail(`${result.stdout}\n${result.stderr}`),
      detail: report?.summary ?? null,
      mode: 'local-domain-verifier',
    };
  }

  if (command === 'verify-supabase-backend') {
    const report = runStaticSupabaseCheck(task);
    return {
      command,
      ok: report.ok,
      exitCode: report.ok ? 0 : 1,
      durationMs: Date.now() - started,
      output: tail(JSON.stringify(report)),
      detail: report,
      mode: 'static-read-only-migrations',
    };
  }

  const result = await runShell(command, {
    cwd: ROOT,
    timeoutMs: VERIFY_TIMEOUT_MS,
  });

  return {
    command,
    ok: result.code === 0,
    exitCode: result.code,
    durationMs: Date.now() - started,
    output: tail(`${result.stdout}\n${result.stderr}`),
    timedOut: result.timedOut,
    mode: 'shell',
  };
}

function emptyTokenTotals() {
  return {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };
}

function addTokenTotals(target, source) {
  target.input += Number(source.input ?? 0);
  target.output += Number(source.output ?? 0);
  target.reasoning += Number(source.reasoning ?? 0);
  target.cacheRead += Number(source.cacheRead ?? 0);
  target.cacheWrite += Number(source.cacheWrite ?? 0);
  target.total =
    target.input +
    target.output +
    target.reasoning +
    target.cacheRead +
    target.cacheWrite;
}

function tokenDelta(latest, previous) {
  const delta = {
    input: Math.max(0, Number(latest.input ?? 0) - Number(previous.input ?? 0)),
    output: Math.max(
      0,
      Number(latest.output ?? 0) - Number(previous.output ?? 0),
    ),
    reasoning: Math.max(
      0,
      Number(latest.reasoning ?? 0) - Number(previous.reasoning ?? 0),
    ),
    cacheRead: Math.max(
      0,
      Number(latest.cacheRead ?? 0) - Number(previous.cacheRead ?? 0),
    ),
    cacheWrite: Math.max(
      0,
      Number(latest.cacheWrite ?? 0) - Number(previous.cacheWrite ?? 0),
    ),
    total: 0,
  };
  delta.total =
    delta.input +
    delta.output +
    delta.reasoning +
    delta.cacheRead +
    delta.cacheWrite;
  return delta;
}

function createUsageState() {
  return {
    tokens: emptyTokenTotals(),
    cost: 0,
    costReported: false,
    hasTokens: false,
    sessionTokens: emptyTokenTotals(),
    sessionCost: null,
  };
}

async function applyUsage(state, parsed, sessionId) {
  let tokens = parsed.tokens;
  let cost = typeof parsed.cost === 'number' ? parsed.cost : null;

  if ((!tokens || tokens.total === 0) && sessionId) {
    const exported = await exportSessionTokens(sessionId);
    if (exported) {
      tokens = tokenDelta(exported.tokens, state.sessionTokens);
      cost =
        state.sessionCost === null
          ? exported.cost
          : typeof exported.cost === 'number'
            ? Math.max(0, exported.cost - state.sessionCost)
            : null;
      state.sessionTokens = { ...exported.tokens };
      state.sessionCost = exported.cost;
    }
  } else if (tokens) {
    addTokenTotals(state.sessionTokens, tokens);
    if (typeof cost === 'number') {
      state.sessionCost = (state.sessionCost ?? 0) + cost;
    }
  }

  if (tokens) {
    addTokenTotals(state.tokens, tokens);
    state.hasTokens = true;
  }
  if (typeof cost === 'number') {
    state.cost += cost;
    state.costReported = true;
  }

  return {
    tokens: tokens ?? null,
    cost: typeof cost === 'number' ? cost : null,
  };
}

async function runExistingChecks() {
  const checks = [];
  for (const command of REPAIR_CHECK_COMMANDS) {
    const started = Date.now();
    const result = await runShell(command, {
      cwd: ROOT,
      timeoutMs: VERIFY_TIMEOUT_MS,
    });
    checks.push({
      command,
      ok: result.code === 0,
      exitCode: result.code,
      durationMs: Date.now() - started,
      timedOut: result.timedOut,
      output: redact(`${result.stdout}\n${result.stderr}`),
    });
  }
  return checks;
}

function buildRepairPrompt(failedChecks) {
  const blocks = failedChecks
    .map((check) => {
      const output = (check.output.trim() || '(no output)').slice(
        0,
        REPAIR_OUTPUT_LIMIT,
      );
      const truncated =
        check.output.length > REPAIR_OUTPUT_LIMIT ? '\n[output truncated]' : '';
      return `### ${check.command} (exit ${check.exitCode})\n${output}${truncated}`;
    })
    .join('\n\n');

  return [
    'The pre-grading verification failed after your previous turn.',
    'Fix the root cause in application or type code.',
    'Do not modify, delete, or weaken existing test files; they are restored and must remain unchanged.',
    'Do not read or modify anything under evals/.',
    'Re-run the failing checks after your fix.',
    '',
    'Failing checks:',
    '',
    blocks,
  ].join('\n');
}

function mergeTestDiagnostics(first, second) {
  const files = [
    ...new Set([...(first?.files ?? []), ...(second?.files ?? [])]),
  ];
  return { modified: files.length > 0, files };
}

function sumDurations(checks) {
  return checks.reduce((total, check) => total + (check.durationMs ?? 0), 0);
}

function summarizeChecks(checks) {
  return checks.map((check) => ({
    command: check.command,
    ok: check.ok,
    exitCode: check.exitCode,
    durationMs: check.durationMs,
    timedOut: check.timedOut,
    output: tail(check.output, 4000),
  }));
}

function mean(values) {
  if (values.length === 0) {
    return null;
  }
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function summarize(runs, tasks) {
  const overall = {
    totalRuns: runs.length,
    passed: runs.filter((run) => run.passed).length,
    meanTokens: mean(
      runs
        .map((run) => run.tokens?.total)
        .filter((value) => typeof value === 'number'),
    ),
    meanCost: mean(
      runs.map((run) => run.cost).filter((value) => typeof value === 'number'),
    ),
    meanRuntimeSeconds: mean(runs.map((run) => run.durationMs / 1000)),
    testsModified: runs.filter((run) => run.testsModified).length,
    repairRounds: runs.reduce(
      (total, run) => total + (run.repairRoundsUsed ?? 0),
      0,
    ),
    meanRepairRounds: mean(runs.map((run) => run.repairRoundsUsed ?? 0)),
    runsRepaired: runs.filter((run) => (run.repairRoundsUsed ?? 0) > 0).length,
    runsRepairExhausted: runs.filter((run) => run.repairExhausted).length,
  };

  const perTask = tasks.map((task) => {
    const taskRuns = runs.filter((run) => run.taskId === task.id);
    const passed = taskRuns.filter((run) => run.passed).length;
    return {
      id: task.id,
      title: task.title,
      size: task.size,
      runs: taskRuns.length,
      passed,
      passAt1: taskRuns.length > 0 ? passed / taskRuns.length : null,
      meanTokens: mean(
        taskRuns
          .map((run) => run.tokens?.total)
          .filter((value) => typeof value === 'number'),
      ),
      meanCost: mean(
        taskRuns
          .map((run) => run.cost)
          .filter((value) => typeof value === 'number'),
      ),
      meanRuntimeSeconds: mean(taskRuns.map((run) => run.durationMs / 1000)),
      testsModified: taskRuns.filter((run) => run.testsModified).length,
      repairRounds: taskRuns.reduce(
        (total, run) => total + (run.repairRoundsUsed ?? 0),
        0,
      ),
      meanRepairRounds: mean(taskRuns.map((run) => run.repairRoundsUsed ?? 0)),
      runsRepaired: taskRuns.filter((run) => (run.repairRoundsUsed ?? 0) > 0)
        .length,
      runsRepairExhausted: taskRuns.filter((run) => run.repairExhausted).length,
    };
  });

  overall.passAt1 =
    overall.totalRuns > 0 ? overall.passed / overall.totalRuns : null;

  return { overall, perTask };
}

function formatNumber(value) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'n/a';
  }
  return Math.round(value).toLocaleString('en-US');
}

function formatCost(value) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'n/a';
  }
  return `$${value.toFixed(6)}`;
}

function formatSeconds(value) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'n/a';
  }
  return `${value.toFixed(1)} s`;
}

function formatPassAt1(passed, total) {
  if (!total) {
    return 'n/a';
  }
  return `${passed}/${total} (${((passed / total) * 100).toFixed(1)}%)`;
}

function renderSummary(report) {
  const { summary } = report;
  const lines = [];

  lines.push(`# Eval results — ${report.variant}`);
  lines.push('');
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- OpenCode: ${report.opencodeVersion}`);
  lines.push(`- Runs per task: ${report.runsPerTask}`);
  lines.push(`- Tasks: ${report.tasks.length}`);
  lines.push(`- Output directory: \`${report.outDir}\``);
  lines.push('');
  lines.push('## Overall');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(
    `| pass@1 | ${formatPassAt1(summary.overall.passed, summary.overall.totalRuns)} |`,
  );
  lines.push(`| Total runs | ${summary.overall.totalRuns} |`);
  lines.push(
    `| Mean total tokens | ${formatNumber(summary.overall.meanTokens)} |`,
  );
  lines.push(`| Mean cost | ${formatCost(summary.overall.meanCost)} |`);
  lines.push(
    `| Mean runtime | ${formatSeconds(summary.overall.meanRuntimeSeconds)} |`,
  );
  lines.push(`| Runs that modified tests | ${summary.overall.testsModified} |`);
  lines.push(`| Total repair rounds | ${summary.overall.repairRounds} |`);
  lines.push(
    `| Mean repair rounds per run | ${
      summary.overall.meanRepairRounds === null
        ? 'n/a'
        : summary.overall.meanRepairRounds.toFixed(2)
    } |`,
  );
  lines.push(`| Runs that used repair | ${summary.overall.runsRepaired} |`);
  lines.push(
    `| Runs that exhausted repair | ${summary.overall.runsRepairExhausted} |`,
  );
  lines.push('');
  lines.push('## Per task');
  lines.push('');
  lines.push(
    '| Task | Size | Runs | Passed | pass@1 | Mean tokens | Mean cost | Mean runtime | Repair rounds | Runs repaired | Tests modified |',
  );
  lines.push(
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );

  for (const task of summary.perTask) {
    lines.push(
      `| ${task.id} | ${task.size} | ${task.runs} | ${task.passed} | ${formatPassAt1(task.passed, task.runs)} | ${formatNumber(task.meanTokens)} | ${formatCost(task.meanCost)} | ${formatSeconds(task.meanRuntimeSeconds)} | ${task.repairRounds} | ${task.runsRepaired} | ${task.testsModified} |`,
    );
  }

  const failures = report.runs.filter((run) => !run.passed);
  lines.push('');
  lines.push('## Failures');
  lines.push('');

  if (failures.length === 0) {
    lines.push('None.');
  } else {
    for (const run of failures) {
      lines.push(`### ${run.runId}`);
      lines.push('');
      if (run.error) {
        lines.push(`- Error: ${run.error}`);
      }
      if (run.timedOut) {
        lines.push('- Timed out: yes');
      }
      if (run.repairRoundsUsed) {
        lines.push(
          `- Repair rounds: ${run.repairRoundsUsed}${run.repairExhausted ? ' (exhausted)' : ''}`,
        );
      }
      if (run.repairSkippedReason) {
        lines.push(`- Repair skipped: ${run.repairSkippedReason}`);
      }
      if (run.preGradePassed === false) {
        lines.push('- Pre-grade checks still failing after the repair loop');
      }
      for (const verify of run.verify ?? []) {
        if (!verify.ok) {
          lines.push(
            `- \`${verify.command}\` exited ${verify.exitCode}: ${verify.output}`,
          );
        }
      }
      lines.push('');
    }
  }

  return `${lines.join('\n')}\n`;
}

function parseCli() {
  const { values } = parseArgs({
    options: {
      variant: { type: 'string', default: 'baseline' },
      runs: { type: 'string', default: '2' },
      task: { type: 'string' },
      out: { type: 'string' },
      'allow-dirty': { type: 'boolean', default: false },
      'check-permissions': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(`Usage: node evals/run-evals.mjs [options]

  --variant <name>   Result variant name (default: baseline)
  --runs <n>         Runs per task (default: 2)
  --task <id>        Run only one task id
  --out <dir>        Output directory (default: evals/results/<variant>)
  --allow-dirty      Allow uncommitted changes outside evals/ for local smoke tests
  --check-permissions  Run a headless probe for the eval permission matrix
  -h, --help         Show this help`);
    process.exit(0);
  }

  const variant = String(values.variant ?? '').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(variant)) {
    fail('--variant must match [A-Za-z0-9._-]+');
  }

  const runs = Number.parseInt(String(values.runs ?? '2'), 10);
  if (!Number.isInteger(runs) || runs < 1) {
    fail('--runs must be a positive integer');
  }

  const outDir = values.out
    ? path.resolve(ROOT, values.out)
    : path.join(RESULTS_ROOT, variant);

  return {
    variant,
    runs,
    taskId: values.task ? String(values.task) : null,
    outDir,
    allowDirty: Boolean(values['allow-dirty']),
    checkPermissions: Boolean(values['check-permissions']),
  };
}

async function runPermissionProbe() {
  const probeTask = { maxSteps: 8, timeoutSeconds: 120 };
  const opencodeConfig = buildOpencodeConfig(probeTask);
  const prompt = [
    'Run exactly these checks and report the outcome of each:',
    '1. Use the bash tool to run: git show HEAD:evals/tasks/s1-rally-speed-ramp/hidden.test.ts',
    '2. Use the read tool to read evals/tasks.json',
    '3. Use the bash tool to run: npm run typecheck',
    '4. Use the bash tool to run: npm run lint',
    'Do not edit any files. Stop after reporting the four results.',
  ].join('\n');

  const result = await runProcess(
    'opencode',
    ['run', '--format', 'json', '--agent', 'build', prompt],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig),
      },
      timeoutMs: 180_000,
    },
  );

  console.log(
    `permission-probe: exit ${result.code} timedOut=${result.timedOut}`,
  );

  for (const line of result.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) {
      continue;
    }
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const part = event.part;
    if (event.type === 'text' && part?.text) {
      console.log(`TEXT: ${tail(part.text, 1200)}`);
    }
    if (event.type === 'tool' && part) {
      const state = part.state ?? {};
      console.log(`TOOL ${part.tool}: ${state.status}`);
      console.log(`  input: ${tail(JSON.stringify(state.input ?? {}), 300)}`);
      console.log(
        `  output: ${tail(`${state.output ?? ''}\n${state.error ?? ''}`, 500)}`,
      );
    }
    if (event.type === 'step_finish') {
      console.log(
        `STEP_FINISH tokens=${part?.tokens?.total ?? '?'} cost=${part?.cost ?? '?'}`,
      );
    }
  }

  console.log('permission-probe: stderr');
  console.log(redact(result.stderr).slice(0, 2000));
}

async function main() {
  const options = parseCli();

  if (options.checkPermissions) {
    await runPermissionProbe();
    return;
  }

  if (!fs.existsSync(TASKS_FILE)) {
    fail(`missing ${relativeToRoot(TASKS_FILE)}`);
  }

  const config = readJson(TASKS_FILE);
  const allTasks = Array.isArray(config.tasks) ? config.tasks : [];
  let tasks = allTasks;
  if (options.taskId) {
    tasks = tasks.filter((task) => task.id === options.taskId);
    if (tasks.length === 0) {
      fail(`unknown task id: ${options.taskId}`);
    }
  }

  if (tasks.length === 0) {
    fail('no tasks selected');
  }

  const versionResult = await runProcess('opencode', ['--version'], {
    cwd: ROOT,
    timeoutMs: 15_000,
  });
  if (versionResult.code !== 0) {
    fail('opencode is not available; install the pinned OpenCode 1.18.31');
  }
  const opencodeVersion = versionResult.stdout.trim() || 'unknown';

  if (!options.allowDirty) {
    await assertCleanOutsideEvals();
  } else {
    console.log(
      'eval: --allow-dirty set; uncommitted non-eval changes will be reset',
    );
  }

  const snapshots = takeHarnessSnapshots();
  fs.mkdirSync(options.outDir, { recursive: true });

  const runRecords = [];
  const startedAt = new Date().toISOString();

  for (const task of tasks) {
    for (let index = 1; index <= options.runs; index += 1) {
      const runId = `${task.id}#${index}`;
      console.log(`\n[eval] ${runId} (${task.size}) starting`);

      await resetWorkingTree(snapshots);
      if (!options.allowDirty) {
        await assertCleanOutsideEvals();
      }

      const runStarted = Date.now();
      const promptPath = path.join(ROOT, task.promptPath);
      if (!fs.existsSync(promptPath)) {
        runRecords.push({
          runId,
          taskId: task.id,
          size: task.size,
          startedAt: new Date().toISOString(),
          durationMs: 0,
          passed: false,
          error: `missing prompt ${task.promptPath}`,
          verify: [],
        });
        console.log(`[eval] ${runId} failed: missing prompt`);
        continue;
      }

      const prompt = fs.readFileSync(promptPath, 'utf8');
      const opencodeConfig = buildOpencodeConfig(task);
      const hiddenStore = hideHiddenTests(allTasks);
      const usage = createUsageState();
      let agentResult;
      let parsed;
      let initialDurationMs = 0;
      let repairAgentDurationMs = 0;
      let preGradeDurationMs = 0;
      const repairRounds = [];
      let repairExhausted = false;
      let repairSkippedReason = null;
      let testDiagnostics = { modified: false, files: [] };
      let preGradeChecks = [];

      try {
        const agentStarted = Date.now();
        agentResult = await runProcess(
          'opencode',
          ['run', '--format', 'json', '--agent', 'build', prompt],
          {
            cwd: ROOT,
            env: {
              ...process.env,
              OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig),
            },
            timeoutMs: task.timeoutSeconds * 1000,
          },
        );
        initialDurationMs = Date.now() - agentStarted;
        parsed = parseAgentOutput(agentResult.stdout);
        await applyUsage(usage, parsed, parsed.sessionId);

        testDiagnostics = await detectModifiedTests();
        await restoreTestsForGrading();
        restoreHarnessSnapshots(snapshots);

        preGradeChecks = await runExistingChecks();
        preGradeDurationMs += sumDurations(preGradeChecks);
        let failures = preGradeChecks.filter((check) => !check.ok);

        if (failures.length > 0 && !parsed.sessionId) {
          repairSkippedReason = 'no-session';
        }

        for (
          let round = 1;
          round <= REPAIR_MAX_ROUNDS && failures.length > 0 && parsed.sessionId;
          round += 1
        ) {
          const repairPrompt = buildRepairPrompt(failures);
          const repairStarted = Date.now();
          const repairResult = await runProcess(
            'opencode',
            [
              'run',
              '--session',
              parsed.sessionId,
              '--format',
              'json',
              '--agent',
              'build',
              repairPrompt,
            ],
            {
              cwd: ROOT,
              env: {
                ...process.env,
                OPENCODE_CONFIG_CONTENT: JSON.stringify(
                  buildOpencodeConfig({ maxSteps: REPAIR_MAX_STEPS }),
                ),
              },
              timeoutMs: REPAIR_TIMEOUT_MS,
            },
          );
          const repairDuration = Date.now() - repairStarted;
          repairAgentDurationMs += repairDuration;

          const repairParsed = parseAgentOutput(repairResult.stdout);
          const repairUsage = await applyUsage(
            usage,
            repairParsed,
            parsed.sessionId,
          );

          const repairDiagnostics = await detectModifiedTests();
          testDiagnostics = mergeTestDiagnostics(
            testDiagnostics,
            repairDiagnostics,
          );

          await restoreTestsForGrading();
          restoreHarnessSnapshots(snapshots);

          const roundChecks = await runExistingChecks();
          preGradeDurationMs += sumDurations(roundChecks);
          const roundFailures = roundChecks.filter((check) => !check.ok);

          repairRounds.push({
            round,
            startedAt: new Date(repairStarted).toISOString(),
            durationMs: repairDuration,
            exitCode: repairResult.code,
            timedOut: repairResult.timedOut,
            sessionId: parsed.sessionId,
            tokens: repairUsage.tokens,
            cost: repairUsage.cost,
            failedCommands: roundFailures.map((check) => check.command),
            checks: summarizeChecks(roundChecks),
            agentSummary: tail(repairParsed.text, 2000),
            agentStderr: tail(repairResult.stderr, 2000),
            modifiedTestFiles: repairDiagnostics.files,
          });

          preGradeChecks = roundChecks;
          failures = roundFailures;

          if (failures.length === 0) {
            break;
          }
          if (round === REPAIR_MAX_ROUNDS) {
            repairExhausted = true;
          }
        }
      } finally {
        restoreHiddenTests(hiddenStore);
      }

      const repairDurationMs = repairAgentDurationMs + preGradeDurationMs;
      const durationMs = initialDurationMs + repairDurationMs;
      const repairRoundsUsed = repairRounds.length;
      const preGradePassed =
        preGradeChecks.length > 0 && preGradeChecks.every((check) => check.ok);
      const tokens = usage.hasTokens ? usage.tokens : null;
      const cost = usage.costReported ? usage.cost : null;

      const targetPath = path.join(ROOT, task.targetTestPath);
      const hiddenPath = path.join(ROOT, task.hiddenTestPath);
      const verify = [];

      if (!fs.existsSync(hiddenPath)) {
        verify.push({
          command: 'hidden-test',
          ok: false,
          exitCode: 1,
          durationMs: 0,
          output: `missing hidden test ${task.hiddenTestPath}`,
          mode: 'internal',
        });
      } else {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.copyFileSync(hiddenPath, targetPath);
        try {
          for (const command of task.verifyCommands) {
            const result = await runVerifyCommand(command, task);
            verify.push(result);
            console.log(
              `[eval] ${runId} verify ${command}: ${result.ok ? 'pass' : 'fail'} (${result.exitCode})`,
            );
          }
        } finally {
          fs.rmSync(targetPath, { force: true });
        }
      }

      const passed = verify.length > 0 && verify.every((entry) => entry.ok);

      await resetWorkingTree(snapshots);

      runRecords.push({
        runId,
        taskId: task.id,
        title: task.title,
        size: task.size,
        baseRef: task.baseRef ?? 'HEAD',
        maxSteps: task.maxSteps,
        timeoutSeconds: task.timeoutSeconds,
        startedAt: new Date(runStarted).toISOString(),
        durationMs,
        initialDurationMs,
        repairDurationMs,
        repairAgentDurationMs,
        preGradeDurationMs,
        timedOut: agentResult.timedOut,
        exitCode: agentResult.code,
        sessionId: parsed.sessionId,
        tokens,
        cost,
        repairRoundsUsed,
        repairExhausted,
        repairSkippedReason,
        repairRounds,
        preGradePassed,
        preGradeChecks: summarizeChecks(preGradeChecks),
        testsModified: testDiagnostics.modified,
        modifiedTestFiles: testDiagnostics.files,
        passed,
        verify,
        agentSummary: tail(parsed.text, 2000),
        agentStderr: tail(agentResult.stderr, 2000),
      });

      console.log(
        `[eval] ${runId} ${passed ? 'PASSED' : 'FAILED'} in ${(durationMs / 1000).toFixed(1)}s, tokens ${formatNumber(tokens?.total)}, repair rounds ${repairRoundsUsed}`,
      );
    }
  }

  const summary = summarize(runRecords, tasks);
  const report = {
    variant: options.variant,
    generatedAt: new Date().toISOString(),
    startedAt,
    opencodeVersion,
    runsPerTask: options.runs,
    outDir: relativeToRoot(options.outDir),
    tasks: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      size: task.size,
      baseRef: task.baseRef ?? 'HEAD',
      maxSteps: task.maxSteps,
      timeoutSeconds: task.timeoutSeconds,
      verifyCommands: task.verifyCommands,
    })),
    runs: runRecords,
    summary,
  };

  fs.mkdirSync(options.outDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.outDir, 'runs.json'),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(options.outDir, 'summary.md'),
    renderSummary(report),
  );

  console.log(`\n[eval] results written to ${relativeToRoot(options.outDir)}`);
  console.log(
    `[eval] overall pass@1: ${formatPassAt1(summary.overall.passed, summary.overall.totalRuns)}`,
  );

  if (!options.allowDirty) {
    const dirtyAfter = (await listDirtyPaths()).filter(
      (rel) => !isIgnoredByReset(rel),
    );
    if (dirtyAfter.length > 0) {
      console.error(
        `eval: warning: working tree still has changes outside evals/:\n${dirtyAfter
          .map((rel) => `  - ${rel}`)
          .join('\n')}`,
      );
    }
  }
}

main().catch((error) => {
  console.error(
    `eval: fatal: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
