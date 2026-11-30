#!/usr/bin/env node
import fs from 'node:fs';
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

function buildOpencodeConfig(task) {
  const base = readJson(path.join(ROOT, 'opencode.json'));
  const config = structuredClone(base);
  config.agent = config.agent ?? {};
  config.agent.build = {
    ...(config.agent.build ?? {}),
    maxSteps: task.maxSteps,
  };
  config.permission = structuredClone(config.permission ?? {});
  config.permission.grep = 'allow';
  if (
    config.permission.bash &&
    typeof config.permission.bash === 'object' &&
    config.permission.bash['*'] === 'ask'
  ) {
    config.permission.bash['*'] = 'allow';
  }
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
  lines.push('');
  lines.push('## Per task');
  lines.push('');
  lines.push(
    '| Task | Size | Runs | Passed | pass@1 | Mean tokens | Mean cost | Mean runtime | Tests modified |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  for (const task of summary.perTask) {
    lines.push(
      `| ${task.id} | ${task.size} | ${task.runs} | ${task.passed} | ${formatPassAt1(task.passed, task.runs)} | ${formatNumber(task.meanTokens)} | ${formatCost(task.meanCost)} | ${formatSeconds(task.meanRuntimeSeconds)} | ${task.testsModified} |`,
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
  };
}

async function main() {
  const options = parseCli();

  if (!fs.existsSync(TASKS_FILE)) {
    fail(`missing ${relativeToRoot(TASKS_FILE)}`);
  }

  const config = readJson(TASKS_FILE);
  let tasks = Array.isArray(config.tasks) ? config.tasks : [];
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
      const agentResult = await runProcess(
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

      const durationMs = Date.now() - runStarted;
      const parsed = parseAgentOutput(agentResult.stdout);
      let tokens = parsed.tokens;
      let cost = parsed.cost;

      if ((!tokens || tokens.total === 0) && parsed.sessionId) {
        const exported = await exportSessionTokens(parsed.sessionId);
        if (exported) {
          tokens = exported.tokens;
          cost = exported.cost;
        }
      }

      const testDiagnostics = await detectModifiedTests();
      await restoreTestsForGrading();
      restoreHarnessSnapshots(snapshots);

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
        timedOut: agentResult.timedOut,
        exitCode: agentResult.code,
        sessionId: parsed.sessionId,
        tokens,
        cost,
        testsModified: testDiagnostics.modified,
        modifiedTestFiles: testDiagnostics.files,
        passed,
        verify,
        agentSummary: tail(parsed.text, 2000),
        agentStderr: tail(agentResult.stderr, 2000),
      });

      console.log(
        `[eval] ${runId} ${passed ? 'PASSED' : 'FAILED'} in ${(durationMs / 1000).toFixed(1)}s, tokens ${formatNumber(tokens?.total)}`,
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
