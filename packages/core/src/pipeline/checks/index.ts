// Stage ⑧ (design/02-analysis-pipeline.md): every step gets checks that are proven red → green on
// the reference timeline — the project's own tests first, then generated checks.
//
// Steps are prepared one at a time (design/02 D5): `prepareChecks` maps the project's tests once,
// then `forStep` proves one step's checks, so the learner can start step 1 while later steps are
// still being prepared. `buildChecks` does every step in a row (the CLI).

import type { AiClient } from "../../ai/client.ts";
import { AiError } from "../../ai/types.ts";
import { joinPath, type Host, type HttpRequest } from "../../host/host.ts";
import { checkSources } from "../../learn/lesson.ts";
import { profileForTrack, profiles } from "../../profiles/index.ts";
import type { Check } from "../../schemas/check.ts";

/** The server an HTTP check starts (check schema `server`). */
type HttpCheckServer = Extract<Check["spec"], { kind: "http" }>["server"];
import type { LearningPath, Step } from "../../schemas/learning-path.ts";
import { browserStatus, runDockerCheck, runHttpCheck, runUiCheck, type Graph, type HttpOutcome, type Scan, type UiOutcome } from "../../sys/knyc-sys.ts";
import { stepOfUnits, type Timeline } from "../timeline.ts";
import { buildUnits, type Units } from "../units.ts";
import { builds, inPackage, packageCommands, packageOf } from "../packages.ts";
import { checkLanguageOf, goPackageName, goPackagePath, pythonModule } from "../language.ts";
import { buildOutDir, checkoutStep, compiledPath } from "../workspace.ts";
import { mapTests, runSuiteAtStep, suitesOf, type SuiteRun, type TestMapping } from "./existing.ts";
import { fragileCheck } from "./audit.ts";
import { goalFromChecks } from "./goal.ts";
import { deploymentCheck, type DeploymentCheck } from "./deployment.ts";
import { databaseOf } from "../database.ts";
import { scriptsFrom, workflowProblems } from "./workflow.ts";
import { askForHttpChecks, describeHttpProblem, type HttpCandidate } from "./http.ts";
import { askForUiChecks, describeUiProblem, uiCandidateFiles, type UiCandidate } from "./ui.ts";
import {
  askForChecks,
  checkCommand,
  CHECKS_DIR,
  CSHARP_CHECKS_PROJECT,
  CSHARP_TEST_PACKAGES,
  csharpCheckFile,
  csharpChecksProject,
  describeProblem,
  goCheckFile,
  prepareCsharpCheck,
  prepareGoCheck,
  relativeImport,
  runCandidate,
  type CandidateCheck,
  type StepContext,
} from "./generated.ts";

/** How a Python package's server runs when no profile says (#128): the scan's launcher reads PORT. */
const PYTHON_RUN = { scripts: [], portEnv: "PORT", readyPaths: ["/"], port: 8000 };

export interface StepChecks {
  stepId: string;
  /** strong: at least one check proven red → green. weak: build only. merged: no tag of its own. */
  strength: "strong" | "weak" | "merged";
  existing: number;
  generated: number;
  aiCalls: number;
  notes: string[];
}

export interface ChecksResult {
  checks: Check[];
  /** Generated check files: path in the working copy → code. */
  files: Map<string, string>;
  path: LearningPath;
  report: StepChecks[];
  discardedTests: TestMapping["discarded"];
}

/** One step's checks, ready for the learner. */
export interface StepChecksResult {
  checks: Check[];
  /** Generated check files: path in the working copy → code. */
  files: Map<string, string>;
  report: StepChecks;
  /** The step with its check ids and strength, prep "checks-ready". */
  step: Step;
}

/** A problem on one log line: its first lines, without TAP's framing ("not ok 1", "error: |-"). */
const logLines = (problem: string) =>
  problem
    .split("\n")
    .filter((l) => l.trim() && !/^\s*(not ok \d|ok \d|error: \|-|---|\.\.\.|duration_ms|type: )/.test(l))
    .slice(0, 4)
    .join(" | ");

export interface ChecksPreparation {
  /** Which of the project's tests prove which step (save it to skip the suite runs next time). */
  mapping: TestMapping;
  /** Proves one step's checks. Steps can be prepared in any order, one call at a time. */
  forStep(stepId: string): Promise<StepChecksResult>;
}

export interface ChecksOptions {
  host: Host;
  sourceRoot: string;
  client: AiClient;
  /** Extra AI rounds per step when its checks don't prove the step. Default 2. */
  retries?: number;
  onProgress?: (message: string) => void;
  now?: () => Date;
  /** The test mapping of an earlier run on the same timeline (the suite isn't run again). */
  mapping?: TestMapping;
  /** Rewrite each step's goal from its proven checks (#84). Default true. */
  rewriteGoals?: boolean;
  /** The units the path teaches (a track's, #86); default: every unit of the graph. */
  units?: Units;
  /** UI checks (#89): the folder Chromium is downloaded into (the app uses its own: none). Without
   * this option, or without Chromium, steps marked "ui" get generated tests. */
  ui?: { browsers?: string };
}

export async function prepareChecks(
  path: LearningPath,
  timeline: Timeline,
  graph: Graph,
  scan: Scan,
  options: ChecksOptions,
): Promise<ChecksPreparation> {
  const log = options.onProgress ?? (() => {});
  const { host } = options;
  const workDir = timeline.workDir;
  const git = (...args: string[]) => host.git(workDir, args);
  const tagged = timeline.steps.filter((s) => s.tag);
  const setupTag = `${path.id}/s00`;
  const previousTag = (stepId: string) => {
    const i = tagged.findIndex((s) => s.stepId === stepId);
    return i <= 0 ? setupTag : tagged[i - 1]!.tag!;
  };

  // A project on Postgres (#116): its tests run next to a Postgres server.
  const database = await databaseOf(graph, (file) => host.readFile(joinPath(options.sourceRoot, file)));
  const candidateRun = (check: CandidateCheck) => runCandidate(host, workDir, check, undefined, database);

  // 1. The project's own tests, each package's suite in its folder (#87).
  const suites = suitesOf(scan);
  /** The suite a test (keyed from the project root) belongs to. */
  const suiteOf = (test: string) => {
    const file = test.split(" › ")[0]!;
    const root = packageOf(suites.map((s) => s.root), file);
    return suites.find((s) => s.root === root) ?? suites[0]!;
  };
  let mapping: TestMapping = options.mapping ?? { byStep: new Map(), discarded: [] };
  if (suites.length > 0 && !options.mapping) {
    const testFiles = graph.files.filter((f) => f.test).map((f) => f.path);
    const runs: SuiteRun[] = [];
    for (const step of [{ stepId: null, tag: setupTag }, ...tagged.map((s) => ({ stepId: s.stepId, tag: s.tag! }))]) {
      runs.push(await runSuiteAtStep(host, workDir, step, scan, testFiles, options.sourceRoot, suites, undefined, database));
      log(`suite at ${step.stepId ?? "s00"}`);
    }
    mapping = mapTests(runs);
  }

  // 2. Generated checks for the steps those tests don't cover.
  const units = options.units ?? buildUnits(graph);
  const stepOf = stepOfUnits(path, units);
  const graphFiles = new Map(graph.files.map((f) => [f.path, f]));
  // The path's track decides: a React frontend path in a repo with an Express API is React's (#92).
  const trackProfile = profileForTrack(scan.frameworks.map((f) => f.profileId), path.trackId);
  const postgres = database === "postgres" ? trackProfile.check.postgres : undefined;
  const profile = postgres ? { ...trackProfile, check: { ...trackProfile.check, ...postgres } } : trackProfile;

  /** What each existing module exports at step k: names the model must use. */
  const exportsAt = (k: number, sources: string[]) =>
    new Map(
      sources.map((src) => {
        const kept = (id: string) => (stepOf.get(id) ?? Infinity) <= k;
        const symbols = graphFiles.get(src)?.symbols ?? [];
        const names = symbols
          .filter((s) => s.exported && !s.name.includes(".") && (kept(`${src}#${s.name}`) || kept(src)))
          .map((s) => {
            const methods = symbols
              .filter((m) => m.kind === "method" && m.name.startsWith(`${s.name}.`) && !m.name.endsWith(".constructor") && !m.name.endsWith(".__init__") && (kept(`${src}#${m.name}`) || kept(src)))
              .map((m) => m.name.slice(s.name.length + 1));
            return `${s.kind} ${s.name}${methods.length ? ` (methods: ${methods.join(", ")})` : ""}`;
          });
        return [src, names] as const;
      }),
    );

  /** Source, at the step, of the local files that the step's changed files import (capped). */
  const contextFor = async (tag: string, before: string, sources: string[]) => {
    const changed = (await git("diff", "--name-only", before, tag, "--", ...sources)).split("\n").filter(Boolean);
    const imported = new Set(
      changed.flatMap((f) => (graphFiles.get(f)?.imports ?? []).map((i) => i.resolved).filter((r): r is string => !!r && sources.includes(r) && !changed.includes(r))),
    );
    const context = new Map<string, string>();
    let budget = 24_000;
    for (const file of imported) {
      const code = await git("show", `${tag}:${file}`);
      if (code.length > budget) continue;
      budget -= code.length;
      context.set(file, code);
    }
    return context;
  };

  // Packages (#87): a generated check lives and runs in its step's package, so that package's
  // dependencies resolve; it imports each module from the build output of the module's package.
  const roots = scan.packages.length > 0 ? scan.packages.map((p) => p.root) : ["."];
  const layouts = new Map<string, Awaited<ReturnType<typeof buildOutDir>>>();
  for (const root of roots) layouts.set(root, await buildOutDir(host, root === "." ? workDir : joinPath(workDir, root)));
  const compiledFromRoot = (src: string) => {
    const root = packageOf(roots, src);
    const compiled = compiledPath(inPackage(root, src), layouts.get(root) ?? null);
    return root === "." ? compiled : `${root}/${compiled}`;
  };
  const stepPackage = (step: Step) => packageOf(roots, step.introduces[0]?.unit.split("#")[0] ?? ".");
  // No .at(): the desktop webview targets ES2020 (older macOS WebKit).
  const last = tagged[tagged.length - 1];

  /** What the check writers get for a step: its diff, what exists, how to import it. */
  async function stepContextAt(step: Step, tag: string) {
    const before = previousTag(step.id);
    const sources = (await git("ls-tree", "-r", "--name-only", tag)).split("\n").filter((f) => graph.files.some((g) => g.path === f && !g.test));
    const root = stepPackage(step);
    const checksDir = root === "." ? CHECKS_DIR : `${root}/${CHECKS_DIR}`;
    const pkg = scan.packages.find((p) => p.root === root) ?? scan.packages[0];
    // A Python package's checks are pytest modules importing the source modules (#128).
    const language = checkLanguageOf(pkg);
    const python = language === "python";
    // Go (#132): the check goes in the package of the step's first unit; other packages are
    // imported by their path in the module (one per folder).
    const go = language === "go" ? await goContext(step, tag, root, sources) : null;
    const csharp = language === "csharp" ? await csharpContext(step, tag, root, checksDir, sources, pkg) : null;
    const ctx: StepContext = {
      step,
      diff: await git("diff", before, tag, "--", ...sources),
      importPaths: go
        ? go.importPaths
        : csharp
        ? csharp.importPaths
        : new Map(
            sources
              .filter((src) => !python || (src.endsWith(".py") && packageOf(roots, src) === root))
              .map((src) => [src, python ? pythonModule(inPackage(root, src)) : relativeImport(checksDir, compiledFromRoot(src))]),
          ),
      // pytest and a test client are dev dependencies, but checks need them (#128).
      dependencies: csharp ? Object.keys(csharp.packages) : [...Object.keys(pkg?.dependencies ?? {}), ...(python ? Object.keys(pkg?.devDependencies ?? {}) : [])],
      language,
      ...(go ? { goPackage: go.goPackage } : {}),
      ...(csharp ? { csharpProject: csharp.project } : {}),
      exports: exportsAt(path.steps.indexOf(step), sources),
      context: await contextFor(tag, before, sources),
      profile,
    };
    return { ctx, before, root, checksDir, language, csharpSupport: csharp?.support };
  }

  /**
   * C# (#134): the checks are a test project of their own in the checks folder, referencing the
   * project of the step's first unit, with the test packages of the solution's test projects.
   */
  async function csharpContext(step: Step, tag: string, root: string, checksDir: string, sources: string[], pkg: Scan["packages"][number] | undefined) {
    const files = (await git("ls-tree", "-r", "--name-only", tag)).split("\n");
    const unitFile = step.introduces.map((u) => u.unit.split("#")[0]!).find((f) => f.endsWith(".cs")) ?? sources.find((s) => s.endsWith(".cs")) ?? "";
    const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
    // The project whose folder holds the unit: the deepest one.
    const csproj =
      files
        .filter((f) => f.endsWith(".csproj") && (dirOf(f) === "" || unitFile.startsWith(`${dirOf(f)}/`)))
        .sort((a, b) => b.length - a.length)[0] ?? files.find((f) => f.endsWith(".csproj") && packageOf(roots, f) === root) ?? "";
    const projectXml = csproj ? await git("show", `${tag}:${csproj}`).catch(() => "") : "";
    const web = /Sdk\s*=\s*"Microsoft\.NET\.Sdk\.Web"/.test(projectXml);
    const framework = pkg?.dotnetVersion ?? "10.0";
    const tests = pkg?.devDependencies ?? {};
    const packages: Record<string, string> = Object.keys(tests).some((name) => /^(?:xunit|xunit\.v3)$/.test(name)) ? { ...tests } : { ...CSHARP_TEST_PACKAGES };
    if (web && !packages["Microsoft.AspNetCore.Mvc.Testing"]) packages["Microsoft.AspNetCore.Mvc.Testing"] = `${framework.split(".")[0]}.0.0`;
    const importPaths = new Map<string, string>();
    for (const src of sources) {
      const ns = graphFiles.get(src)?.namespace;
      if (src.endsWith(".cs") && ns) importPaths.set(src, ns);
    }
    const reference = relativeImport(inPackage(root, checksDir), inPackage(root, csproj)).replace(/^\.\//, "");
    const name = csproj.slice(csproj.lastIndexOf("/") + 1).replace(/\.csproj$/, "");
    return {
      importPaths,
      packages,
      project: { name: name || "the project", web },
      support: [{ path: `${checksDir}/${CSHARP_CHECKS_PROJECT}`, code: csharpChecksProject({ reference, framework, packages }) }],
    };
  }

  /** Go (#132): the package a step's checks go in, and how the module's other packages are imported. */
  async function goContext(step: Step, tag: string, root: string, sources: string[]) {
    const inRoot = (p: string) => (root === "." ? p : `${root}/${p}`);
    const module = /^module\s+(\S+)/m.exec((await git("show", `${tag}:${inRoot("go.mod")}`).catch(() => "")) || "")?.[1] ?? "";
    const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
    const unitFile = step.introduces.map((u) => u.unit.split("#")[0]!).find((f) => f.endsWith(".go")) ?? sources.find((s) => s.endsWith(".go")) ?? inRoot("main.go");
    const code = await git("show", `${tag}:${unitFile}`).catch(() => "");
    const dir = dirOf(inPackage(root, unitFile));
    const importPaths = new Map<string, string>();
    for (const src of sources.filter((s) => s.endsWith(".go") && packageOf(roots, s) === root)) {
      const folder = dirOf(inPackage(root, src));
      if (folder !== dir && ![...importPaths.values()].includes(goPackagePath(module, folder))) importPaths.set(src, goPackagePath(module, folder));
    }
    return { importPaths, goPackage: { dir, name: goPackageName(code) ?? "main" } };
  }

  /**
   * HTTP checks for a step the planner marked "http" (#88), when the project's server starts at
   * that step: proven red → green against it, and still green at the last step. Null when the
   * step should get generated tests instead.
   */
  async function httpChecksFor(step: Step, tag: string, entry: StepChecks): Promise<{ server: HttpCheckServer; candidates: HttpCandidate[] } | null> {
    const root = stepPackage(step);
    const start = packageCommands(scan).find((c) => c.root === root)?.run ?? undefined;
    // A Python server without a profile of its own (#128): the scan's run command reads PORT.
    const run = profile.run ?? (checkLanguageOf(scan.packages.find((p) => p.root === root)) === "python" ? PYTHON_RUN : undefined);
    if (step.checkStrategy !== "http" || !run || !start) return null;
    // Ready once any path answers: the profile's ready path may only exist from a later step.
    const server: HttpCheckServer = { start, root, port: run.port ?? 3000, readyPath: run.readyPaths[0] ?? "/", portEnv: run.portEnv ?? "PORT" };
    const cwd = root === "." ? workDir : joinPath(workDir, root);
    const send = (requests: HttpRequest[]) => runHttpCheck(host, cwd, server, requests, 30_000);

    await checkoutStep(host, workDir, tag, scan);
    const probe = await send([]);
    if (probe.status !== "pass") {
      entry.notes.push(`the server doesn't start at ${step.id} (${probe.error ?? probe.status}); generated tests instead`);
      return null;
    }

    const { ctx, before } = await stepContextAt(step, tag);
    let problems: string[] = [];
    let accepted: HttpCandidate[] = [];
    for (let attempt = 0; attempt <= (options.retries ?? 2) && accepted.length === 0; attempt++) {
      let answer;
      try {
        answer = await askForHttpChecks(options.client, ctx, problems);
      } catch (error) {
        if (!(error instanceof AiError) || error.kind === "auth" || error.kind === "limit") throw error;
        entry.aiCalls += 1;
        entry.notes.push(`http attempt ${attempt + 1}: ${error.message}`);
        continue;
      }
      entry.aiCalls += 1;
      if (answer.checks.length === 0) break;
      const candidates: HttpCandidate[] = answer.checks.map((c) => ({ label: c.label, requests: c.requests as HttpRequest[] }));
      await checkoutStep(host, workDir, tag, scan);
      const atStep: HttpOutcome[] = [];
      for (const c of candidates) atStep.push(await send(c.requests));
      await checkoutStep(host, workDir, before, scan);
      const beforeStep: (HttpOutcome | null)[] = [];
      for (const [i, c] of candidates.entries()) beforeStep.push(atStep[i]!.status === "pass" ? await send(c.requests) : null);
      problems = [];
      candidates.forEach((c, i) => {
        const problem = describeHttpProblem(c.label, atStep[i]!, beforeStep[i] ?? null);
        if (problem) problems.push(problem);
        else accepted.push(c);
      });
      log(`${step.id} http attempt ${attempt + 1}: ${accepted.length}/${candidates.length} checks proven`);
    }
    if (accepted.length > 0 && last && last.tag !== tag) {
      await checkoutStep(host, workDir, last.tag!, scan);
      const kept: HttpCandidate[] = [];
      for (const c of accepted) {
        if ((await send(c.requests)).status === "pass") kept.push(c);
        else entry.notes.push(`"${c.label}" breaks at the last step; dropped`);
      }
      accepted = kept;
    }
    if (accepted.length === 0) {
      entry.notes.push("no HTTP check proven; generated tests instead");
      return null;
    }
    return { server, candidates: accepted };
  }

  /**
   * UI checks for a step the plan marked "ui" (#89), when the project's frontend starts at that
   * step and Chromium is downloaded: Playwright tests proven red → green against it in headless
   * Chromium, and still green at the last step. Null when the step should get generated tests.
   */
  /**
   * The servers a frontend needs running (#92): every other package whose framework is a backend
   * with a start script, on the port the original listens on (the frontend's dev proxy expects it
   * there). In a frontend path they are the original code.
   */
  function backendCompanions(frontendRoot: string): HttpCheckServer[] {
    const commands = packageCommands(scan);
    return scan.frameworks.flatMap((framework) => {
      const backend = profiles[framework.profileId];
      const start = commands.find((c) => c.root === framework.root)?.run;
      if (framework.root === frontendRoot || backend?.kind !== "backend" || !backend.run || !start) return [];
      return [{ start, root: framework.root, port: backend.run.port ?? 3000, readyPath: backend.run.readyPaths[0] ?? "/", portEnv: backend.run.portEnv ?? "PORT", fixedPort: true }];
    });
  }

  async function uiChecksFor(step: Step, tag: string, entry: StepChecks): Promise<{ server: HttpCheckServer; companions: HttpCheckServer[]; candidates: UiCandidate[] } | null> {
    // On a frontend path, also when the project's tests don't cover the step: node tests can't
    // load a Vite package's source, a mount page can.
    if (step.checkStrategy !== "ui" && profile.kind !== "frontend") return null;
    const root = stepPackage(step);
    const start = packageCommands(scan).find((c) => c.root === root)?.run ?? undefined;
    if (!profile.run || !start) {
      entry.notes.push("the frontend has no start script; generated tests instead");
      return null;
    }
    const browsers = options.ui?.browsers;
    if (!options.ui || !(await browserStatus(host, browsers).then((s) => s.installed, () => false))) {
      entry.notes.push("Chromium isn't downloaded; generated tests instead");
      return null;
    }
    const server: HttpCheckServer = {
      start,
      root,
      port: profile.run.port ?? 3000,
      readyPath: profile.run.readyPaths[0] ?? "/",
      portEnv: profile.run.portEnv ?? "PORT",
      ...(profile.run.portArgs ? { portArgs: profile.run.portArgs } : {}),
    };
    const companions = backendCompanions(root);
    const companionsIn = companions.map((c) => ({ ...c, cwd: c.root === "." ? workDir : joinPath(workDir, c.root) }));
    const cwd = root === "." ? workDir : joinPath(workDir, root);
    const checksDir = root === "." ? CHECKS_DIR : `${root}/${CHECKS_DIR}`;
    const test = async (candidate: UiCandidate) => {
      for (const file of candidate.files) await host.writeFile(joinPath(workDir, file.path), file.code);
      try {
        return await runUiCheck(host, cwd, server, [joinPath(workDir, candidate.files[0]!.path)], browsers, 90_000, undefined, companionsIn);
      } finally {
        for (const file of candidate.files) await host.remove(joinPath(workDir, file.path));
      }
    };

    const { ctx, before } = await stepContextAt(step, tag);
    // A frontend step's component can be mounted alone before the app shows it (#92): the files the
    // step changes and those they use, as the checks folder imports them (no extension: the dev
    // server resolves it).
    const mountImports = new Map<string, string>();
    // Next.js (#93): a mount page is a page under app/knyc-checks/<id>/, one folder deeper.
    const mountKind = profile.uiMount ?? "react";
    const inPackageDir = (dir: string) => (root === "." ? dir : `${root}/${dir}`);
    // Angular (#95): the mount is src/main.ts.
    const mountDir = mountKind === "next-app" ? inPackageDir("app/knyc-checks/_") : mountKind === "angular-main" ? inPackageDir("src") : checksDir;
    if (profile.kind === "frontend") {
      const changed = (await git("diff", "--name-only", before, tag)).split("\n").filter(Boolean);
      for (const file of [...changed, ...ctx.context.keys()]) {
        const inside = root === "." || file.startsWith(`${root}/`);
        // A Vue component is imported with its extension (#94).
        if (inside && /\.(tsx?|jsx?|vue)$/.test(file) && !/\.(test|spec)\./.test(file)) mountImports.set(file, relativeImport(mountDir, file.replace(/\.(tsx?|jsx?)$/, "")));
      }
    }
    // The dev server's page loads index.html's entry script; until that file exists the app shows
    // nothing and only mount pages can test the step.
    const inRoot = (file: string) => (root === "." ? file : `${root}/${file}`);
    const html = await git("show", `${tag}:${inRoot("index.html")}`).catch(() => "");
    const entryScript = html.match(/<script[^>]*\bsrc=["']\/?([^"']+)["']/)?.[1];
    const exists = (file: string) => git("cat-file", "-e", `${tag}:${inRoot(file)}`).then(() => true, () => false);
    // Vite: index.html's entry script; a profile's entry files (Next.js: app/page.tsx).
    const appShown = profile.entryFiles ? (await Promise.all(profile.entryFiles.map(exists))).some(Boolean) : !entryScript || (await exists(entryScript));
    // An Angular mount replaces src/main.ts: once the app has its own, no mounts.
    if (mountKind === "angular-main" && appShown) mountImports.clear();
    let problems: string[] = [];
    let accepted: UiCandidate[] = [];
    for (let attempt = 0; attempt <= (options.retries ?? 2) && accepted.length === 0; attempt++) {
      let answer;
      try {
        answer = await askForUiChecks(options.client, ctx, problems, mountImports, appShown, mountKind);
      } catch (error) {
        if (!(error instanceof AiError) || error.kind === "auth" || error.kind === "limit") throw error;
        entry.aiCalls += 1;
        entry.notes.push(`ui attempt ${attempt + 1}: ${error.message}`);
        continue;
      }
      entry.aiCalls += 1;
      if (answer.checks.length === 0) break;
      const candidates: UiCandidate[] = answer.checks.map((c, i) => ({ label: c.label, files: uiCandidateFiles(`${checksDir}/${step.id}-ui-${attempt + 1}-${i + 1}`, c.label, c.body, c.mount, mountKind, root) }));
      await checkoutStep(host, workDir, tag, scan);
      const atStep: UiOutcome[] = [];
      for (const c of candidates) atStep.push(await test(c));
      // Chromium or Node.js missing isn't the model's doing: no retry.
      if (atStep.some((o) => o.status === "unavailable")) {
        entry.notes.push(`UI checks can't run: ${atStep.find((o) => o.status === "unavailable")!.error}; generated tests instead`);
        return null;
      }
      await checkoutStep(host, workDir, before, scan);
      const beforeStep: (UiOutcome | null)[] = [];
      for (const [i, c] of candidates.entries()) beforeStep.push(atStep[i]!.status === "pass" ? await test(c) : null);
      problems = [];
      candidates.forEach((c, i) => {
        const problem = describeUiProblem(c.label, atStep[i]!, beforeStep[i] ?? null);
        if (problem) problems.push(problem);
        else accepted.push(c);
      });
      log(`${step.id} ui attempt ${attempt + 1}: ${accepted.length}/${candidates.length} checks proven`);
      for (const problem of problems) log(`  ${logLines(problem)}`);
    }
    if (accepted.length > 0 && last && last.tag !== tag) {
      await checkoutStep(host, workDir, last.tag!, scan);
      const kept: UiCandidate[] = [];
      for (const c of accepted) {
        if ((await test(c)).status === "pass") kept.push(c);
        else entry.notes.push(`"${c.label}" breaks at the last step; dropped`);
      }
      accepted = kept;
    }
    if (accepted.length === 0) {
      entry.notes.push(`no UI check proven${problems.length > 0 ? ` (last problem: ${problems[0]!.split("\n")[0]})` : ""}; generated tests instead`);
      return null;
    }
    return { server, companions, candidates: accepted };
  }

  /** Generated checks proven red → green for one step, and still green at the last step. */
  async function generatedFor(step: Step, tag: string, entry: StepChecks): Promise<CandidateCheck[]> {
    const { ctx, before, root, checksDir, language, csharpSupport } = await stepContextAt(step, tag);

    let problems: string[] = [];
    let accepted: CandidateCheck[] = [];
    for (let attempt = 0; attempt <= (options.retries ?? 2); attempt++) {
      let answer;
      try {
        answer = await askForChecks(options.client, ctx, problems);
      } catch (error) {
        // A slow or failing call costs this step one attempt; a login problem or a usage limit
        // stops everything (retrying would only fail again).
        if (!(error instanceof AiError) || error.kind === "auth" || error.kind === "limit") throw error;
        entry.aiCalls += 1;
        entry.notes.push(`attempt ${attempt + 1}: ${error.message}`);
        log(`${step.id} attempt ${attempt + 1}: AI ${error.kind}`);
        continue;
      }
      entry.aiCalls += 1;
      if (answer.checks.length === 0) {
        entry.notes.push(`no runtime check: ${answer.reasonIfNone ?? "nothing observable at runtime"}`);
        break;
      }
      problems = [];
      // Fragile checks are refused before running: they could pass here and fail for the learner.
      const candidates = answer.checks
        .map((c, i) => {
          if (language === "go" && ctx.goPackage) {
            // Go (#132): in the package it tests, its names made its own.
            const dir = ctx.goPackage.dir;
            const file = goCheckFile(root === "." ? dir : dir === "." ? root : `${root}/${dir}`, step.id, attempt + 1, i + 1);
            return { ...c, root, file, code: prepareGoCheck(c.code, file, ctx.goPackage.name) };
          }
          if (language === "csharp") {
            const file = csharpCheckFile(checksDir, step.id, attempt + 1, i + 1);
            return { ...c, root, file, code: prepareCsharpCheck(c.code, file), ...(csharpSupport ? { support: csharpSupport } : {}) };
          }
          return {
            ...c,
            root,
            // pytest collects test_*.py files (#128).
            file: language === "python" ? `${checksDir}/test_${step.id}_${attempt + 1}_${i + 1}.py` : `${checksDir}/${step.id}-${attempt + 1}-${i + 1}.test.mjs`,
          };
        })
        .filter((c) => {
          const fragile = fragileCheck(c.code, language);
          for (const problem of fragile) problems.push(`"${c.label}": ${problem}`);
          return fragile.length === 0;
        });
      if (candidates.length === 0) {
        log(`${step.id} attempt ${attempt + 1}: every check is fragile`);
        continue;
      }

      // Go (#132), C# (#134): one at a time, as a check's file shares its package (its test
      // project) with the others'.
      const each = async <T,>(list: CandidateCheck[], run: (c: CandidateCheck, i: number) => Promise<T>): Promise<T[]> => {
        if (language !== "go" && language !== "csharp") return Promise.all(list.map(run));
        const out: T[] = [];
        for (const [i, c] of list.entries()) out.push(await run(c, i));
        return out;
      };
      await checkoutStep(host, workDir, tag, scan);
      const atStep = await each(candidates, (c) => candidateRun(c));
      await checkoutStep(host, workDir, before, scan);
      const beforeStep = await each(candidates, (c, i) => (atStep[i]!.status === "pass" ? candidateRun(c) : Promise.resolve(null)));

      const good: CandidateCheck[] = [];
      candidates.forEach((c, i) => {
        const problem = describeProblem(c.label, atStep[i]!, beforeStep[i] ?? null);
        if (problem) problems.push(problem);
        else good.push(c);
      });
      log(`${step.id} attempt ${attempt + 1}: ${good.length}/${candidates.length} checks proven`);
      for (const problem of problems) log(`  ${logLines(problem)}`);
      if (good.length > 0) {
        accepted = good;
        break;
      }
    }
    if (accepted.length === 0 && problems.length > 0) entry.notes.push(`no proven check after retries; last problem: ${problems[0]!.split("\n")[0]}`);

    // Generated checks must also pass at the last step (they shouldn't break as the code grows).
    if (accepted.length > 0 && last && last.tag !== tag) {
      await checkoutStep(host, workDir, last.tag!, scan);
      const kept: CandidateCheck[] = [];
      for (const check of accepted) {
        if ((await candidateRun(check)).status === "pass") kept.push(check);
        else entry.notes.push(`"${check.label}" breaks at the last step; dropped`);
      }
      accepted = kept;
    }
    return accepted;
  }

  /**
   * How the original declares what a step introduces: each exported symbol's (and method's) first
   * lines up to its opening brace, never its body. The checks often pass values positionally
   * (`notesRouter(store, 100)`), so only these say what the parameters are called (#84).
   */
  async function declarationsAt(step: Step, tag: string): Promise<string[]> {
    const declarations: string[] = [];
    for (const unit of step.introduces) {
      const [file, symbol] = unit.unit.split("#") as [string, string | undefined];
      const node = graphFiles.get(file);
      const code = node ? await git("show", `${tag}:${file}`).catch(() => null) : null;
      if (!node || code === null) continue;
      const lines = code.split("\n");
      const wanted = node.symbols.filter((s) => (symbol ? s.name === symbol || s.name.startsWith(`${symbol}.`) : s.exported || s.kind === "method"));
      for (const s of wanted) {
        const head = lines.slice(s.startLine - 1, Math.min(s.endLine, s.startLine + 3)).join("\n");
        if (!head.trim()) continue;
        // Python (#128): the header ends with the line's colon ("def add(self, note: NoteIn) -> Note:").
        const cut = file.endsWith(".py") ? head.search(/:\s*(?:\n|$)/) : head.search(/\{\s*$|\{\s*\n|=>/m);
        declarations.push(`${file}: ${(cut > 0 ? head.slice(0, cut) : head).replace(/\s+/g, " ").trim()}`);
      }
    }
    return declarations.slice(0, 40);
  }

  /** The project's own test files (for goals of steps its tests check), read once. */
  let tests: Promise<Map<string, string>> | null = null;
  const projectTests = () =>
    (tests ??= (async () => {
      const files = new Map<string, string>();
      for (const file of graph.files.filter((f) => f.test)) {
        const code = await host.readFile(joinPath(options.sourceRoot, file.path)).catch(() => null);
        if (code !== null) files.set(file.path, code);
      }
      return files;
    })());

  /**
   * The deployment track (#100): a check per Dockerfile, compose file and workflow the step adds,
   * proven red → green like the others. Without Docker, the step keeps its build checks.
   */
  async function deploymentChecksFor(step: Step, tag: string, entry: StepChecks): Promise<DeploymentCheck[] | null> {
    if (profile.kind !== "deployment") return null;
    const readyPath = (folder: string) => {
      const root = packageOf(roots, `${folder}/x`);
      const framework = scan.frameworks.find((f) => f.root === root);
      return (framework && profiles[framework.profileId]?.run?.readyPaths[0]) ?? "/";
    };
    const candidates: DeploymentCheck[] = [];
    for (const file of new Set(step.introduces.map((u) => units.byId.get(u.unit)?.file).filter((f): f is string => !!f))) {
      const content = await git("show", `${tag}:${file}`).catch(() => null);
      const check = content === null ? null : deploymentCheck(file, graphFiles.get(file)?.language ?? "", content, readyPath);
      if (check) candidates.push(check);
    }
    if (candidates.length === 0) return null;

    const run = async (check: DeploymentCheck): Promise<{ status: string; error?: string }> => {
      const spec = check.spec;
      if (spec.kind === "workflow") {
        const read = (p: string) => host.readFile(joinPath(workDir, p));
        const text = await read(spec.file).catch(() => null);
        const problems = text === null ? [`${spec.file} doesn't exist`] : await workflowProblems(text, scriptsFrom(read));
        return problems.length === 0 ? { status: "pass" } : { status: "fail", error: problems.join("; ") };
      }
      const job = spec.kind === "compose" ? { compose: spec.file } : { context: spec.context, dockerfile: spec.dockerfile, ...(spec.run ? { run: spec.run } : {}) };
      const outcome = await runDockerCheck(host, workDir, job, check.timeoutMs);
      return { status: outcome.status, ...(outcome.error ? { error: outcome.error } : {}) };
    };
    await checkoutStep(host, workDir, tag, scan);
    const atStep = [];
    for (const check of candidates) atStep.push(await run(check));
    if (atStep.some((o) => o.status === "unavailable")) {
      entry.notes.push("Docker isn't running; checked by its build instead");
      return null;
    }
    await checkoutStep(host, workDir, previousTag(step.id), scan);
    const accepted: DeploymentCheck[] = [];
    for (const [i, check] of candidates.entries()) {
      if (atStep[i]!.status !== "pass") {
        entry.notes.push(`"${check.label}" fails on the code right after the step: ${atStep[i]!.error ?? atStep[i]!.status}`);
      } else if ((await run(check)).status === "pass") {
        entry.notes.push(`"${check.label}" already passes before the step`);
      } else accepted.push(check);
    }
    log(`${step.id} deployment: ${accepted.length}/${candidates.length} checks proven`);
    return accepted.length > 0 ? accepted : null;
  }

  async function forStep(stepId: string): Promise<StepChecksResult> {
    const step = path.steps.find((s) => s.id === stepId);
    if (!step) throw new Error(`the path has no step ${stepId}`);
    const at = (options.now ?? (() => new Date()))().toISOString();
    const build = timeline.steps.find((s) => s.stepId === stepId);
    const existing = mapping.byStep.get(stepId) ?? [];
    const entry: StepChecks = { stepId, strength: "weak", existing: existing.length, generated: 0, aiCalls: 0, notes: [] };
    let generated: CandidateCheck[] = [];
    let http: Awaited<ReturnType<typeof httpChecksFor>> = null;
    let ui: Awaited<ReturnType<typeof uiChecksFor>> = null;
    let deployment: DeploymentCheck[] | null = null;
    if (build?.mergedInto) {
      entry.strength = "merged";
      entry.notes.push(`doesn't build alone; merged into ${build.mergedInto}`);
    } else if (build?.tag && existing.length === 0) {
      deployment = await deploymentChecksFor(step, build.tag, entry);
      if (!deployment) http = await httpChecksFor(step, build.tag, entry);
      if (!deployment && !http) ui = await uiChecksFor(step, build.tag, entry);
      if (!deployment && !http && !ui) generated = await generatedFor(step, build.tag, entry);
    }

    // Check documents and the updated step.
    const checks: Check[] = [];
    const files = new Map<string, string>();
    const add = (check: Omit<Check, "schemaVersion" | "id" | "stepId">) => {
      checks.push({ schemaVersion: 1, id: `chk-${step.id}-${checks.length + 1}`, stepId: step.id, ...check });
    };
    const proven = { failsOnPrevious: true, passesOnReference: true, at };

    for (const test of existing) {
      const name = test.split(" › ").slice(1).join(" › ");
      const suite = suiteOf(test);
      const command = mapping.isolated?.includes(test) && suite.isolated ? suite.isolated : suite.command;
      add({ label: name, origin: "repo", timeoutMs: 120_000, validation: proven, spec: { kind: "test", root: suite.root, runner: suite.runner as "vitest", command, filter: [name], files: [], ...(database ? { database } : {}) } });
    }
    for (const check of generated) {
      files.set(check.file, check.code);
      for (const file of check.support ?? []) files.set(file.path, file.code);
      // dotnet test restores and builds the checks' project first (#134): slower.
      const timeoutMs = check.file.endsWith(".cs") ? 180_000 : 60_000;
      const specFiles = [...(check.support ?? []).map((f) => f.path), check.file];
      add({ label: check.label, origin: "generated", timeoutMs, validation: proven, spec: { kind: "test", root: check.root ?? ".", runner: "other", command: checkCommand(check), filter: [], files: specFiles, ...(database ? { database } : {}) } });
    }
    for (const candidate of http?.candidates ?? []) {
      add({ label: candidate.label, origin: "generated", timeoutMs: 60_000, validation: proven, spec: { kind: "http", server: http!.server, requests: candidate.requests as Extract<Check["spec"], { kind: "http" }>["requests"] } });
    }
    for (const candidate of ui?.candidates ?? []) {
      for (const file of candidate.files) files.set(file.path, file.code);
      add({ label: candidate.label, origin: "generated", timeoutMs: 90_000, validation: proven, spec: { kind: "ui", server: ui!.server, files: candidate.files.map((f) => f.path), ...(ui!.companions.length > 0 ? { companions: ui!.companions } : {}) } });
    }
    for (const check of deployment ?? []) {
      add({ label: check.label, origin: "generated", timeoutMs: check.timeoutMs, validation: proven, spec: check.spec });
    }
    entry.generated = generated.length + (http?.candidates.length ?? 0) + (ui?.candidates.length ?? 0) + (deployment?.length ?? 0);
    if (entry.strength !== "merged") entry.strength = checks.length > 0 ? "strong" : "weak";
    if (entry.strength === "weak") {
      // One build check per package that builds (#87).
      const packages = builds(packageCommands(scan));
      for (const { root, command } of packages) {
        const label = packages.length === 1 ? "The project builds" : `${root === "." ? "The project root" : root} builds`;
        add({ label, origin: "generated", timeoutMs: 300_000, spec: { kind: "build", root, command } });
      }
    }

    // The goal, rewritten from the proven checks so it names their contracts (#84).
    let goal = step.goal;
    // HTTP checks have no code: their requests are what the goal must name.
    const httpSources = (http?.candidates ?? []).map((c) => ({ label: c.label, file: "(HTTP requests)", code: JSON.stringify(c.requests, null, 2) }));
    const sources = options.rewriteGoals === false ? [] : [...checkSources(checks, files, existing.length > 0 ? await projectTests() : new Map()), ...httpSources];
    if (sources.length > 0) {
      try {
        const tag = build?.tag ?? timeline.steps.find((s) => s.stepId === build?.mergedInto)?.tag;
        goal = await goalFromChecks(options.client, step, sources, tag ? await declarationsAt(step, tag) : []);
        entry.aiCalls += 1;
        entry.notes.push("goal rewritten from its checks");
      } catch (error) {
        // A login problem or a usage limit stops everything, as for the checks themselves.
        if (error instanceof AiError && (error.kind === "auth" || error.kind === "limit")) throw error;
        entry.notes.push(`goal kept: ${error instanceof Error ? error.message : String(error)}`);
      }
      log(`${step.id} goal ${goal === step.goal ? "kept" : "rewritten"}`);
    }
    return {
      checks,
      files,
      report: entry,
      step: {
        ...step,
        goal,
        checkIds: checks.map((c) => c.id),
        checkStrength: entry.strength === "strong" ? "strong" : "weak",
        prep: "checks-ready",
      },
    };
  }

  return { mapping, forStep };
}

/** Every step's checks, in path order. */
export async function buildChecks(
  path: LearningPath,
  timeline: Timeline,
  graph: Graph,
  scan: Scan,
  options: ChecksOptions,
): Promise<ChecksResult> {
  const preparation = await prepareChecks(path, timeline, graph, scan, options);
  const results: StepChecksResult[] = [];
  for (const step of path.steps) results.push(await preparation.forStep(step.id));
  return {
    checks: results.flatMap((r) => r.checks),
    files: new Map(results.flatMap((r) => [...r.files])),
    path: { ...path, steps: results.map((r) => r.step) },
    report: results.map((r) => r.report),
    discardedTests: preparation.mapping.discarded,
  };
}

export { mapTests, runSuiteAtStep, suiteCommand } from "./existing.ts";
