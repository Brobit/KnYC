// Running a step's checks in the learner's workspace (#62, design/04 §7): one Run for the whole
// step. Dependencies are installed when missing and the project is built first, as the checks were
// proven on built code (design/02 ⑧). Test files the learner shouldn't edit (generated checks, the
// project's own tests) are copied in only while the checks run.

import type { DockerSpec, HttpRequest, HttpServer } from "../host/host.ts";
import { reportFileFor } from "../pipeline/checks/existing.ts";
import { failureExcerpt } from "../pipeline/checks/generated.ts";
import { scriptsFrom, workflowProblems } from "../pipeline/checks/workflow.ts";
import { builds, dependenciesDir, installs, missingToolchain, type PackageCommands } from "../pipeline/packages.ts";
import type { Check, CheckRun } from "../schemas/check.ts";
import type { PathProgress, Progress } from "../schemas/progress.ts";
import type { CheckOutcome, DockerOutcome, HttpOutcome, UiOutcome } from "../sys/knyc-sys.ts";
import { knycPaths } from "./documents.ts";

/** The workspace folder, relative paths with "/". `write` creates missing folders. */
export interface WorkspaceFiles {
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export interface CheckCommand {
  command: string;
  /** Package folder, relative to the workspace. */
  root: string;
  timeoutMs: number;
  env?: Record<string, string>;
  /** Jest/Vitest JSON report the command writes, relative to `root`. */
  report?: string;
  /** A database server the command needs (#116): Postgres, in Docker. */
  database?: "postgres";
}

export interface RunStepChecksInput {
  checks: Check[];
  pathId: string;
  files: WorkspaceFiles;
  /** Runs one command in the workspace (timeout, process-tree kill, optional report). */
  run: (request: CheckCommand) => Promise<CheckOutcome>;
  /** project.json's commands, per package: install where `node_modules` is missing, build before the checks. */
  commands?: PackageCommands;
  /** Whether a package's dependencies are installed; by default, its `node_modules` exists. Docker
   * mode (#91) asks the container, where they live in a volume. */
  installed?: (root: string) => Promise<boolean>;
  /** The project's own test files, stored under `.knyc/checks/<pathId>/tests/`. */
  testFiles?: string[];
  onResult?: (run: CheckRun) => void;
  /** Runs a Docker check in the workspace (src-tauri `workspace_docker_check`, #90). */
  runDocker?: (request: { timeoutMs: number; spec: DockerSpec }) => Promise<DockerOutcome>;
  /** Runs an HTTP check against the project's server (src-tauri `workspace_http_check`, #88). */
  runHttp?: (request: { root: string; timeoutMs: number; server: HttpServer; requests: HttpRequest[] }) => Promise<HttpOutcome>;
  /** Runs UI tests in Chromium against the project's frontend (src-tauri `workspace_ui_check`, #89);
   * `files` are relative to the workspace. */
  runUi?: (request: { root: string; timeoutMs: number; server: HttpServer; files: string[]; companions?: (HttpServer & { root: string })[] }) => Promise<UiOutcome>;
  now?: () => Date;
}

/** Docker mode (#91): `installed` for runStepChecks, asking the container whether the package's
 * node_modules (or .venv, #127) volume has anything in it. */
export const installedInContainer =
  (run: RunStepChecksInput["run"]) =>
  async (root: string): Promise<boolean> =>
    (await run({ command: 'test -n "$(ls -A node_modules .venv 2>/dev/null)"', root, timeoutMs: 120_000 })).status === "pass";

/** A Docker check's outcome as a CheckRun; without Docker, an error that says so. */
export function dockerRun(checkId: string, outcome: DockerOutcome, at: string): CheckRun {
  const status = outcome.status === "unavailable" ? "error" : outcome.status;
  const message = outcome.status === "unavailable" ? "This check needs Docker, installed and running." : outcome.error;
  const output = outcome.output.length > MAX_OUTPUT ? outcome.output.slice(-MAX_OUTPUT) : outcome.output;
  return { checkId, at, status, durationMs: outcome.durationMs, output, failures: status === "pass" ? [] : [{ message: `${message ?? "The Docker check failed."}${outcome.output.trim() ? `\n${outcome.output.trim().split("\n").slice(-15).join("\n")}` : ""}` }] };
}

/** An HTTP check's outcome as a CheckRun: each request's answer, then what the server printed. */
export function httpRun(checkId: string, outcome: HttpOutcome, at: string): CheckRun {
  const lines = outcome.requests.map((r) => `${r.method} ${r.path} → ${r.status ?? "no answer"}${r.problem ? `: ${r.problem}` : ""}`);
  const output = [...lines, ...(outcome.error ? [outcome.error] : []), ...(outcome.output.trim() ? ["", "Server output:", outcome.output.trim()] : [])].join("\n");
  const failures = [
    ...(outcome.error && outcome.status !== "pass" ? [{ message: `${outcome.error}${outcome.output.trim() ? `\n${outcome.output.trim().split("\n").slice(-15).join("\n")}` : ""}` }] : []),
    ...outcome.requests.filter((r) => r.problem).map((r) => ({ message: `${r.method} ${r.path}: ${r.problem}`, actual: r.body || undefined })),
  ];
  return { checkId, at, status: outcome.status, durationMs: outcome.durationMs, output: output.length > MAX_OUTPUT ? output.slice(-MAX_OUTPUT) : output, failures };
}

/** A UI check's outcome as a CheckRun (#89): each failed test's error, what the page logged, and
 * what it showed (its accessibility tree, for "Explain this failure"), plus a screenshot. */
export function uiRun(checkId: string, outcome: UiOutcome, at: string): CheckRun {
  const status = outcome.status === "unavailable" ? "error" : outcome.status;
  const failed = outcome.tests.filter((t) => t.status !== "pass");
  const failures =
    status === "pass"
      ? []
      : failed.length > 0
        ? failed.map((t) => ({
            message: [
              t.error ?? "The UI test failed.",
              ...(t.pageErrors.length > 0 ? ["", "The page logged:", ...t.pageErrors.map((e) => `- ${e}`)] : []),
              ...(t.snapshot ? ["", `The page${t.url ? ` (${t.url})` : ""} showed:`, t.snapshot] : []),
            ].join("\n"),
            file: t.file,
          }))
        : [{ message: `${outcome.status === "unavailable" ? "This check runs in Chromium, which isn't ready: " : ""}${outcome.error ?? "The UI check failed."}${outcome.output.trim() ? `\n${outcome.output.trim().split("\n").slice(-15).join("\n")}` : ""}` }];
  const lines = outcome.tests.map((t) => `${t.status === "pass" ? "✓" : "✗"} ${t.file} (${t.durationMs} ms)`);
  const output = [...lines, ...(outcome.output.trim() ? ["", "Output:", outcome.output.trim()] : [])].join("\n");
  const shot = failed.find((t) => t.screenshot)?.screenshot;
  return {
    checkId,
    at,
    status,
    durationMs: outcome.durationMs,
    output: output.length > MAX_OUTPUT ? output.slice(-MAX_OUTPUT) : output,
    failures,
    ...(shot ? { screenshot: `data:image/jpeg;base64,${shot}` } : {}),
  };
}

const MAX_OUTPUT = 64 * 1024;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const BUILD_TIMEOUT_MS = 5 * 60_000;

const outputOf = (outcome: CheckOutcome) => {
  const text = [outcome.run?.stdout, outcome.run?.stderr, outcome.error].filter(Boolean).join("\n").trim();
  return text.length > MAX_OUTPUT ? text.slice(-MAX_OUTPUT) : text;
};

/** Runs every check of a step; results come in check order, and one by one through `onResult`. */
export async function runStepChecks(input: RunStepChecksInput): Promise<CheckRun[]> {
  const { checks, files, run } = input;
  const at = () => (input.now ?? (() => new Date()))().toISOString();
  const paths = knycPaths(input.pathId);
  const results = new Map<string, CheckRun>();
  const record = (check: Check, outcome: CheckOutcome, failure?: CheckRun["failures"][number]) => {
    const result: CheckRun = {
      checkId: check.id,
      at: at(),
      status: outcome.status,
      durationMs: outcome.run?.durationMs ?? 0,
      output: outputOf(outcome),
      failures: outcome.status === "pass" ? [] : [failure ?? { message: failureExcerpt(outcome) || outcome.error || "The check failed." }],
    };
    results.set(check.id, result);
    input.onResult?.(result);
  };
  const done = () => checks.map((c) => results.get(c.id)!);
  const failRest = (status: CheckRun["status"], message: string, outcome: CheckOutcome) => {
    for (const check of checks) if (!results.has(check.id)) record(check, { ...outcome, status }, { message: `${message}\n${failureExcerpt(outcome)}`.trim() });
    return done();
  };

  // 1. Dependencies, once per package that installs (once at a workspace's root, #87).
  const commands = input.commands ?? [];
  for (const { root, command } of installs(commands)) {
    const dir = dependenciesDir(command);
    const ready = input.installed ? await input.installed(root) : await files.exists(root === "." ? dir : `${root}/${dir}`);
    if (ready) continue;
    const installed = await run({ command, root, timeoutMs: INSTALL_TIMEOUT_MS });
    if (installed.status !== "pass") {
      const missing = missingToolchain(command, `${installed.run?.stderr ?? ""}\n${installed.run?.stdout ?? ""}\n${installed.error ?? ""}`);
      return failRest("error", missing ?? `Installing the dependencies${root === "." ? "" : ` of ${root}`} failed.`, installed);
    }
  }

  // 2. The build, package by package. A build check is its package's build; the others need
  // every build to pass.
  for (const { root, command } of builds(commands)) {
    const built = await run({ command, root, timeoutMs: BUILD_TIMEOUT_MS });
    for (const check of checks) if (check.spec.kind === "build" && check.spec.root === root) record(check, built);
    if (built.status !== "pass") return failRest("fail", "The project doesn't build yet, so this check can't run.", built);
  }

  // 3. The checks, with their test files copied in for the time of the run.
  const copied: string[] = [];
  // Top folders made for the copies (".knyc-checks"), removed with them.
  const madeDirs = new Set<string>();
  // A check's file where the learner has one (an Angular mount's src/main.ts, #95): the learner's
  // is put back afterwards, never removed.
  const restore = new Map<string, string>();
  const copy = async (from: string, to: string) => {
    const top = to.includes("/") ? to.slice(0, to.indexOf("/")) : null;
    if (top && !madeDirs.has(top) && !(await files.exists(top))) madeDirs.add(top);
    // Copied for an earlier check (C#'s test project, #134): only written again.
    if (!copied.includes(to)) {
      if (await files.exists(to)) {
        if (!restore.has(to)) restore.set(to, await files.read(to));
      } else copied.push(to);
    }
    await files.write(to, await files.read(from));
  };
  try {
    const repo = checks.filter((c) => c.origin === "repo" && c.spec.kind === "test");
    if (repo.length > 0) for (const file of input.testFiles ?? []) await copy(paths.testFile(file), file);

    // The project's suite runs once per command; each check is one of its tests.
    const suites = new Map<string, Check[]>();
    for (const check of repo) if (check.spec.kind === "test") suites.set(`${check.spec.root}\u0000${check.spec.command}`, [...(suites.get(`${check.spec.root}\u0000${check.spec.command}`) ?? []), check]);
    for (const list of suites.values()) {
      const spec = list[0]!.spec as Extract<Check["spec"], { kind: "test" }>;
      const report = reportFileFor(spec.runner);
      copied.push(spec.root === "." ? report : `${spec.root}/${report}`);
      const timeoutMs = Math.max(...list.map((c) => c.timeoutMs));
      const outcome = await run({ command: spec.command, root: spec.root, timeoutMs, report, ...(spec.database ? { database: spec.database } : {}) });
      for (const check of list) {
        const name = check.spec.kind === "test" ? check.spec.filter[0] : undefined;
        const test = outcome.tests?.tests.find((t) => t.name === name);
        if (!test) {
          record(check, { ...outcome, status: outcome.status === "timeout" ? "timeout" : "fail" }, { message: `The test "${name}" didn't run.\n${failureExcerpt(outcome)}`.trim() });
        } else {
          const status = test.status === "pass" ? "pass" : "fail";
          const failure = test.failure ? { ...test.failure, file: test.failure.file ?? test.file } : { message: `The test "${name}" ${test.status === "skip" ? "was skipped" : "failed"}.` };
          record(check, { ...outcome, status, run: outcome.run && { ...outcome.run, durationMs: test.durationMs } }, failure);
        }
      }
    }

    for (const check of checks) {
      if (results.has(check.id)) continue;
      const spec = check.spec;
      if (spec.kind === "test") {
        for (const file of spec.files) await copy(paths.checkFile(file), file);
        // PORT=0: a server started by the project's entry point gets a free port (as when proven).
        record(check, await run({ command: spec.command, root: spec.root, timeoutMs: check.timeoutMs, env: { PORT: "0" }, ...(spec.database ? { database: spec.database } : {}) }));
        // Go (#132), C# (#134): a check's file is compiled with the package's (the test project's)
        // others; one that doesn't compile yet mustn't fail the next check.
        for (const file of spec.files.filter((f) => (f.endsWith(".go") || f.endsWith(".cs")) && copied.includes(f))) {
          await files.remove(file).catch(() => {});
          copied.splice(copied.indexOf(file), 1);
        }
      } else if (spec.kind === "build") {
        record(check, await run({ command: spec.command, root: spec.root, timeoutMs: check.timeoutMs }));
      } else if (spec.kind === "docker" && input.runDocker) {
        const outcome = await input.runDocker({ timeoutMs: check.timeoutMs, spec: { context: spec.context, dockerfile: spec.dockerfile, ...(spec.run ? { run: spec.run } : {}) } });
        const result = dockerRun(check.id, outcome, at());
        results.set(check.id, result);
        input.onResult?.(result);
      } else if (spec.kind === "compose" && input.runDocker) {
        const result = dockerRun(check.id, await input.runDocker({ timeoutMs: check.timeoutMs, spec: { compose: spec.file } }), at());
        results.set(check.id, result);
        input.onResult?.(result);
      } else if (spec.kind === "workflow") {
        // Read and judged here: nothing runs (#100).
        const started = Date.now();
        const text = await input.files.read(spec.file).catch(() => null);
        const problems = text === null ? [`${spec.file} doesn't exist`] : await workflowProblems(text, scriptsFrom((p) => input.files.read(p)));
        const result: CheckRun = { checkId: check.id, at: at(), status: problems.length === 0 ? "pass" : "fail", durationMs: Date.now() - started, output: problems.join("\n"), failures: problems.map((message) => ({ message })) };
        results.set(check.id, result);
        input.onResult?.(result);
      } else if (spec.kind === "http" && input.runHttp) {
        // The server starts in its package for this check, and is stopped after it (#88).
        const outcome = await input.runHttp({ root: spec.server.root, timeoutMs: check.timeoutMs, server: spec.server, requests: spec.requests });
        const result = httpRun(check.id, outcome, at());
        results.set(check.id, result);
        input.onResult?.(result);
      } else if (spec.kind === "ui" && input.runUi) {
        // The UI tests are in the workspace only while they run (#89), like generated tests.
        for (const file of spec.files) await copy(paths.checkFile(file), file);
        // The tests themselves; a mount page and its module (#92) are only served.
        const tests = spec.files.filter((f) => f.endsWith(".ui.mjs"));
        const outcome = await input.runUi({ root: spec.server.root, timeoutMs: check.timeoutMs, server: spec.server, files: tests.length > 0 ? tests : spec.files, ...(spec.companions?.length ? { companions: spec.companions } : {}) });
        const result = uiRun(check.id, outcome, at());
        results.set(check.id, result);
        input.onResult?.(result);
      } else {
        record(check, { status: "error", error: `"${spec.kind}" checks can't run in the app yet.` });
      }
    }
  } finally {
    for (const file of copied) await files.remove(file).catch(() => {});
    for (const [file, content] of restore) await files.write(file, content).catch(() => {});
    for (const dir of madeDirs) await files.remove(dir).catch(() => {});
  }
  return done();
}

/** Keeps the last `keep` runs of a step (design/03: runs/<pathId>/<stepId>.jsonl). */
export async function appendRuns(files: WorkspaceFiles, pathId: string, stepId: string, runs: CheckRun[], keep = 50): Promise<void> {
  const file = knycPaths(pathId).runs(stepId);
  const before = (await files.exists(file)) ? (await files.read(file)).split("\n").filter(Boolean) : [];
  // Screenshots stay in memory: 50 runs of them would make the file heavy.
  const lines = [...before, ...runs.map(({ screenshot: _, ...r }) => JSON.stringify(r))].slice(-keep);
  await files.write(file, `${lines.join("\n")}\n`);
}

/** The latest run of each check of a step, for showing the last results when the step opens. */
export async function latestRuns(files: WorkspaceFiles, pathId: string, stepId: string): Promise<Map<string, CheckRun>> {
  const file = knycPaths(pathId).runs(stepId);
  const latest = new Map<string, CheckRun>();
  if (!(await files.exists(file))) return latest;
  for (const line of (await files.read(file)).split("\n")) {
    if (!line.trim()) continue;
    try {
      const run = JSON.parse(line) as CheckRun;
      latest.set(run.checkId, run);
    } catch {
      // A line cut by a crash: skip it.
    }
  }
  return latest;
}

/** One more attempt at the step; passed once every check passes (design/03 progress.json). */
export function withCheckAttempt(progress: Progress, pathId: string, stepId: string, passed: boolean, now: Date): Progress {
  const path: PathProgress | undefined = progress.paths[pathId];
  if (!path) return progress;
  const step = path.steps[stepId] ?? { status: "available", attempts: 0, hintsUsed: [], revealed: false, timeSpentSec: 0 };
  const at = now.toISOString();
  const status = step.status === "passed" || passed ? "passed" : "in-progress";
  return {
    ...progress,
    paths: {
      ...progress.paths,
      [pathId]: {
        ...path,
        steps: {
          ...path.steps,
          [stepId]: { ...step, status, attempts: step.attempts + 1, startedAt: step.startedAt ?? at, ...(passed && !step.passedAt ? { passedAt: at } : {}) },
        },
      },
    },
  };
}
