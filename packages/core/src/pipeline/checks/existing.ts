// Stage ⑧, part 1 (design/02): the project's own tests, mapped to steps with no AI. A test belongs
// to the first step where it turns green, provided it stays green until the last step.

import { joinPath, type Host } from "../../host/host.ts";
import { runCommand, type Scan } from "../../sys/knyc-sys.ts";
import type { Database } from "../database.ts";
import { checkoutStep } from "../workspace.ts";

export const REPORT_FILE = ".knyc-report.json";
/** pytest's report is JUnit XML (#128). */
export const PYTEST_REPORT_FILE = ".knyc-report.xml";

/** dotnet test's TRX report (#134). */
export const TRX_REPORT_FILE = ".knyc-report.trx";

/** The report file a runner's suite command writes. */
export const reportFileFor = (runner: string) => (runner === "pytest" ? PYTEST_REPORT_FILE : runner === "dotnet" ? TRX_REPORT_FILE : REPORT_FILE);

/**
 * How pytest runs in KnYC (#128): through the venv's Python with the project folder importable
 * (`-m`), no .pyc files or cache folder in the learner's workspace, no warnings summary.
 */
export const PYTEST = "python -B -m pytest -q -p no:cacheprovider -p no:warnings";

/** The suite command with a report, for the runners KnYC can read. */
export function suiteCommand(runner: string): string | null {
  if (runner === "vitest") return `npx vitest run --reporter=json --outputFile=${REPORT_FILE}`;
  if (runner === "jest") return `npx jest --json --outputFile=${REPORT_FILE}`;
  // A test file that can't be imported yet (its module comes in a later step) mustn't stop the
  // others; xunit1 gives each test its file.
  if (runner === "pytest") return `${PYTEST} --continue-on-collection-errors -o junit_family=xunit1 --junitxml=${PYTEST_REPORT_FILE}`;
  // Go (#132): its JSON events are the report; a package whose tests don't compile yet is one
  // "(could not run)" entry, the other packages still run.
  if (runner === "go") return `go test -json ./... > ${REPORT_FILE}`;
  // .NET (#134): from the test project's folder; a project that doesn't compile yet writes no
  // report, and its tests count as red.
  if (runner === "dotnet") return `dotnet test --logger "trx;LogFileName=${TRX_REPORT_FILE}" --results-directory .`;
  return null;
}

export type TestStatus = "pass" | "fail" | "skip";

export interface SuiteRun {
  /** null for s00 (setup only). */
  stepId: string | null;
  tag: string;
  built: boolean;
  /** "tests/notes.api.test.ts › /notes returns 404 for unknown routes" → status. */
  results: Map<string, TestStatus>;
  /** pytest without the conftest files (#128): the same tests, when a suite has an `isolated` command. */
  isolated?: Map<string, TestStatus>;
}

export const testKey = (file: string, name: string) => `${file} › ${name}`;

/** A package's test suite: where it runs and the command with a report (#87). */
export interface Suite {
  root: string;
  runner: string;
  command: string;
  /** The report file the command writes, in `root`. */
  report: string;
  /**
   * pytest (#128): the same suite with `--noconftest`. A conftest that imports the app (FastAPI's
   * TestClient fixture) fails to load until the app's last step, and takes every test with it;
   * tests that don't use its fixtures can turn green earlier this way.
   */
  isolated?: string;
}

/** The suites KnYC can read, one per package with a known test runner. */
export function suitesOf(scan: Scan): Suite[] {
  return scan.testRunners.flatMap((r) => {
    const command = suiteCommand(r.runner);
    if (!command) return [];
    return [{ root: r.root, runner: r.runner, command, report: reportFileFor(r.runner), ...(r.runner === "pytest" ? { isolated: `${command} --noconftest` } : {}) }];
  });
}

/**
 * Checks out a step, builds it, puts the original tests back and runs each package's suite. Test
 * keys use paths from the project root, so a test is known with its package.
 */
export async function runSuiteAtStep(
  host: Host,
  workDir: string,
  step: { stepId: string | null; tag: string },
  scan: Scan,
  testFiles: string[],
  sourceRoot: string,
  suites: Suite[],
  timeoutMs = 5 * 60_000,
  database?: Database,
): Promise<SuiteRun> {
  const { build } = await checkoutStep(host, workDir, step.tag, scan, timeoutMs);
  const results = new Map<string, TestStatus>();
  if (build.status !== "pass") return { ...step, built: false, results };

  for (const file of testFiles) await host.copyFile(joinPath(sourceRoot, file), joinPath(workDir, file));
  const hasConftest = testFiles.some((f) => f === "conftest.py" || f.endsWith("/conftest.py"));
  let isolated: Map<string, TestStatus> | undefined;
  for (const suite of suites) {
    const cwd = suite.root === "." ? workDir : joinPath(workDir, suite.root);
    const run = async (command: string, into: Map<string, TestStatus>) => {
      const outcome = await runCommand(host, cwd, command, { report: suite.report ?? reportFileFor(suite.runner), timeoutMs, ...(database ? { database } : {}) });
      for (const test of outcome.tests?.tests ?? []) {
        // "(could not run)" entries stand for a whole file that can't load yet: its tests are red.
        const file = suite.root === "." ? test.file : `${suite.root}/${test.file}`;
        if (!test.name.endsWith("(could not run)")) into.set(testKey(file, test.name), test.status);
      }
    };
    await run(suite.command, results);
    // Without the conftest only when it could matter: there is one, and some test isn't green.
    const keys = [...results].filter(([key]) => suite.root === "." || key.startsWith(`${suite.root}/`));
    if (suite.isolated && hasConftest && (keys.length === 0 || keys.some(([, status]) => status !== "pass"))) {
      isolated ??= new Map();
      await run(suite.isolated, isolated);
    }
  }
  return { ...step, built: true, results, ...(isolated ? { isolated } : {}) };
}

export interface TestMapping {
  /** stepId → keys of the tests that turn green at that step. */
  byStep: Map<string, string[]>;
  /** Tests proven with the suite's `isolated` command (pytest --noconftest, #128); their checks run it. */
  isolated?: string[];
  /** Tests that can't prove a step, with why. */
  discarded: { test: string; reason: string }[];
}

/** `runs` in timeline order, starting with s00. A test missing from a run counts as red there. */
export function mapTests(runs: SuiteRun[]): TestMapping {
  const all = new Set(runs.flatMap((r) => [...r.results.keys()]));
  const byStep = new Map<string, string[]>();
  const discarded: TestMapping["discarded"] = [];
  const isolated: string[] = [];
  type Verdict = { first: number } | { reason: string };

  /** Where a test turns green for good, from its status at each run. */
  const verdict = (status: (run: SuiteRun) => TestStatus): Verdict => {
    const first = runs.findIndex((r) => status(r) === "pass");
    if (first < 0) return { reason: runs.some((r) => status(r) === "skip") ? "skipped" : "never passes" };
    if (runs[first]!.stepId === null) return { reason: "passes before any step (tests nothing the learner writes)" };
    const breaksLater = runs.slice(first + 1).find((r) => status(r) !== "pass");
    if (breaksLater) return { reason: `passes at ${runs[first]!.stepId} but not at ${breaksLater.stepId}` };
    return { first };
  };

  for (const test of [...all].sort()) {
    const normal = verdict((r) => r.results.get(test) ?? "fail");
    // Without the conftest (#128): a run that didn't need it counts as its normal result.
    const alone = runs.some((r) => r.isolated?.has(test)) ? verdict((r) => (r.isolated ? (r.isolated.get(test) ?? "fail") : (r.results.get(test) ?? "fail"))) : null;
    const earlier = alone && "first" in alone && (!("first" in normal) || alone.first < normal.first);
    const chosen = earlier ? alone : normal;
    if (!("first" in chosen)) {
      discarded.push({ test, reason: chosen.reason });
      continue;
    }
    if (earlier) isolated.push(test);
    const stepId = runs[chosen.first]!.stepId!;
    byStep.set(stepId, [...(byStep.get(stepId) ?? []), test]);
  }
  return { byStep, discarded, ...(isolated.length > 0 ? { isolated } : {}) };
}
