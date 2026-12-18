// Stage ⑧, part 2 (design/02): checks written by the AI for steps the project's tests don't
// cover. They use Node's built-in test runner on the compiled code, so they need no extra
// dependency; in a Python project, pytest on the source modules (#128); in a Go module, a
// `_test.go` file in the package it tests (#132); in a .NET solution, an xUnit test class in a test
// project KnYC adds next to it (#134). Each one must fail
// before its step, pass at its step, and pass at the last step.

import { z } from "zod";
import type { AiClient } from "../../ai/client.ts";
import { joinPath, type Host } from "../../host/host.ts";
import type { Profile } from "../../profiles/index.ts";
import type { Step } from "../../schemas/learning-path.ts";
import { runCommand, type CheckOutcome } from "../../sys/knyc-sys.ts";
import type { Database } from "../database.ts";
import { fenceOf, type CheckLanguage } from "../language.ts";
import { PYTEST } from "./existing.ts";

export const CHECKS_DIR = ".knyc-checks";

export const CHECKS_SYSTEM = `You write automated checks for KnYC, an app that teaches a codebase by having learners rebuild it step by step.
A check proves that one step is done: it must FAIL on the code before the step and PASS on the code after it.
Write small, deterministic tests with Node's built-in test runner. Only test behavior the step adds.`;

/** The same for a Python project (#128): pytest. */
export const PYTHON_CHECKS_SYSTEM = `You write automated checks for KnYC, an app that teaches a codebase by having learners rebuild it step by step.
A check proves that one step is done: it must FAIL on the code before the step and PASS on the code after it.
The project is written in Python: write small, deterministic pytest tests. Only test behavior the step adds.`;

/** The same for a Go module (#132): go test. */
export const GO_CHECKS_SYSTEM = `You write automated checks for KnYC, an app that teaches a codebase by having learners rebuild it step by step.
A check proves that one step is done: it must FAIL on the code before the step and PASS on the code after it.
The project is written in Go: write small, deterministic tests with the standard testing package. Only test behavior the step adds.`;

/** The same for a .NET solution (#134): xUnit. */
export const CSHARP_CHECKS_SYSTEM = `You write automated checks for KnYC, an app that teaches a codebase by having learners rebuild it step by step.
A check proves that one step is done: it must FAIL on the code before the step and PASS on the code after it.
The project is written in C#: write small, deterministic xUnit tests. Only test behavior the step adds.`;

export const checksSystem = (language: CheckLanguage = "javascript") =>
  language === "python" ? PYTHON_CHECKS_SYSTEM : language === "go" ? GO_CHECKS_SYSTEM : language === "csharp" ? CSHARP_CHECKS_SYSTEM : CHECKS_SYSTEM;

export const generatedAnswer = z.object({
  checks: z
    .array(
      z.object({
        label: z.string().min(5).max(80).describe("Shown to the learner: 'POST /notes returns 201'"),
        code: z.string().min(20).describe("A complete test file: ESM with node:test and node:assert/strict, a pytest module in a Python project, a Go _test.go file in a Go module, or a C# xUnit test class in a .NET project"),
      }),
    )
    .max(3)
    .describe("1-3 checks; an empty list when the step adds nothing observable at runtime (types only)"),
  reasonIfNone: z.string().max(300).optional(),
});
export type GeneratedAnswer = z.infer<typeof generatedAnswer>;

export interface StepContext {
  step: Step;
  /** `git diff` of the step's source changes. */
  diff: string;
  /** Source file → specifier to import its compiled code from the checks folder (a Python module
   * name, "app.store", in a Python project). */
  importPaths: Map<string, string>;
  /** Package dependencies the tests may import (e.g. express). */
  dependencies: string[];
  /**
   * Source file → what it exports at this step ("class LinksStore (methods: get, save…)").
   * Without it the model guesses names of code added in earlier steps.
   */
  exports: Map<string, string[]>;
  /** Full source, at this step, of the local files the step's changed files import. */
  context: Map<string, string>;
  /** The project's framework profile: how its steps are usually checked (#85). */
  profile?: Profile;
  /** What the checks are written in (#128); JavaScript by default. */
  language?: CheckLanguage;
  /** Go (#132): the package the checks go in (its folder in the module, and its name). */
  goPackage?: { dir: string; name: string };
  /** C# (#134): the project the checks test, and whether it's an ASP.NET Core app. */
  csharpProject?: { name: string; web: boolean };
}

/** The rules for a check file, per language. */
function fileRules(ctx: StepContext): string {
  if (ctx.language === "csharp") {
    const project = ctx.csharpProject ?? { name: "the project", web: false };
    return `Rules for each check file:
- A C# file with one public xUnit test class, in a test project of its own that references ${project.name}: tests are
  \`[Fact]\` (or \`[Theory]\` with \`[InlineData]\`) public methods, asserting with Assert.*. Start it with its \`using\`s
  (Xunit and the project's namespaces); KnYC sets its namespace.
- Use only the .NET base library, xUnit, and these packages if useful: ${ctx.dependencies.join(", ") || "none"}.
- The project's code is in these namespaces:
${[...ctx.importPaths].map(([src, ns]) => `  - ${src} → ${ns}`).join("\n") || "  (none)"}
- Before this step, the types or methods it adds don't exist: the check must fail then (a compile error is fine).
- Test behavior: call the code and assert on what it returns or does. A check that only creates an object, or only
  asserts that something isn't null, proves nothing. If the step only adds types or nothing callable, return no
  checks and say why.
- Use only the public API: public types, constructors, methods and properties. Never use reflection or internal
  members: the learner may name them differently. To control time, pass a TimeProvider or a clock the way the code
  allows (a constructor parameter), or don't assert on it.${
      project.web
        ? `
- The web app: test it in-process with Microsoft.AspNetCore.Mvc.Testing's WebApplicationFactory<Program> and its
  CreateClient(); never start a server on a fixed port.`
        : ""
    }
- No sleeps longer than 2 seconds, no network access outside localhost, no files written outside Path.GetTempPath().`;
  }
  if (ctx.language === "go") {
    const pkg = ctx.goPackage ?? { dir: ".", name: "main" };
    return `Rules for each check file:
- A Go test file in package \`${pkg.name}\` (folder ${pkg.dir === "." ? "the module's root" : pkg.dir}), run with \`go test\` there: it starts
  with \`package ${pkg.name}\`, and its tests are \`func TestXxx(t *testing.T)\`. Being in the package, it calls its unexported
  functions and methods directly; give it no other helpers' names than its own.
- Use only the standard library (testing, net/http/httptest, encoding/json, strings, errors…) and these modules if useful:
  ${ctx.dependencies.join(", ") || "none"}.
- Import the project's other packages with exactly these paths:
${[...ctx.importPaths].map(([src, path]) => `  - ${src} → "${path}"`).join("\n") || "  (none)"}
- Before this step, the functions or types it adds don't exist: the check must fail then (a compile error is fine).
- Test behavior: call the code and compare what it returns or does with t.Fatalf / t.Errorf ("got …, want …"). A check
  that only refers to a function, or only checks that something isn't nil, proves nothing. If the step only adds
  types or nothing callable, return no checks and say why.
- Use only what the code offers: exported names, the package's functions and methods, struct fields the step's code
  sets itself. Never set a field the learner may name differently to control the code (a clock, a counter).
- HTTP handlers: call them in-process with httptest.NewRecorder and httptest.NewRequest, or start an httptest.NewServer;
  never listen on a fixed port.
- No sleeps longer than 2 seconds, no network access outside localhost, no files written outside t.TempDir().`;
  }
  if (ctx.language === "python") {
    return `Rules for each check file:
- A pytest module, run with \`python -m pytest <file>\` from the project root (the project's folder is importable). Name the
  test functions test_*. Plain \`assert\` statements; pytest.raises for expected errors.
- Use only the standard library, pytest, and these packages if useful: ${ctx.dependencies.join(", ") || "none"}.
- Import the project's code from its source modules, with exactly these module names:
${[...ctx.importPaths].map(([src, module]) => `  - ${src} → ${module}`).join("\n")}
- Before this step, the modules or functions it adds don't exist: the check must fail then (a failing import is fine).
- Test behavior: call the code and assert on what it returns or does. A check that only imports a module, or only
  checks that something exists or is callable, proves nothing. If the step only adds types or nothing callable,
  return no checks and say why.
- Use only the public API: names without a leading underscore, constructor arguments, methods and what they return.
  Never read or set an object's internal attributes (no \`store._now = …\`): the learner may name them differently.
  To control time or randomness, pass it in the way the code allows (a constructor parameter), or don't assert on it.
- Web apps: call them in-process (FastAPI's TestClient, Flask's test_client, Django's test Client) when the step
  provides the app object; never start a server on a fixed port.
- No sleeps longer than 2 seconds, no network access outside localhost, no files written outside pytest's tmp_path.`;
  }
  return `Rules for each check file:
- ESM JavaScript, run with \`node --test <file>\` from the project root after the project is built.
- Use only node:test, node:assert/strict, global fetch, and these packages if useful: ${ctx.dependencies.join(", ") || "none"}.
- Import the project's code from its compiled output, with exactly these specifiers:
${[...ctx.importPaths].map(([src, spec]) => `  - ${src} → "${spec}"`).join("\n")}
- Before this step, the modules or functions it adds don't exist: the check must fail then (a failing import is fine).
- Test behavior: call the code and assert on what it returns or does. A check that only imports a module, or only
  checks that something exists or is a function, proves nothing. If the step only adds types or nothing callable,
  return no checks and say why.
- Use only the public API: exported names, constructor arguments, methods and what they return. Never read or set
  an object's internal fields (no \`store.now = …\`): the learner may name them differently. To control time or
  randomness, pass it in the way the code allows (a constructor parameter), or don't assert on it.
- Servers: listen on port 0, read the port from server.address(), and close them at the end. To start the
  project's own entry point as a process, first get a free port (listen on 0 with node:net, read it, close),
  pass it through PORT, and wait until fetch succeeds; never use a fixed port, and don't depend on the exact
  text the program prints unless the goal states it.
- No timers longer than 2 seconds, no network access outside localhost, no files written.`;
}

/** A profile's recipe is written in its language (#135: SQLAlchemy's in Python, EF Core's in C#). */
const RECIPE_FENCE: Record<CheckLanguage, string> = { javascript: "js", python: "python", go: "go", csharp: "csharp" };

export function checksPrompt(ctx: StepContext, problems: string[] = []): string {
  const language =
    ctx.language === "python"
      ? "\nLanguage: Python (write the checks with pytest)"
      : ctx.language === "go"
      ? "\nLanguage: Go (write the checks with go test)"
      : ctx.language === "csharp"
      ? "\nLanguage: C# (write the checks with xUnit)"
      : "";
  return `Step ${ctx.step.id}: ${ctx.step.title}${language}
Goal: ${ctx.step.goal}

The code this step adds (diff from the previous step):
\`\`\`diff
${ctx.diff}
\`\`\`

What each module exports at this step (use these exact names; nothing else exists):
${[...ctx.exports].map(([src, names]) => `- ${src}: ${names.join("; ") || "nothing"}`).join("\n")}
${[...ctx.context]
  .map(([src, code]) => `\nSource of ${src}, which the new code uses:\n\`\`\`${fenceOf(src)}\n${code}\n\`\`\``)
  .join("")}
${
  ctx.profile && ctx.profile.check.hints.length > 0
    ? `
How steps of ${ctx.profile.kind === "generic" ? "projects like this one" : `${ctx.profile.label} projects`} are usually checked:
${ctx.profile.check.hints.map((h) => `- ${h}`).join("\n")}
${ctx.profile.check.recipe ? `\nCode that works for this, to copy into a check:\n\`\`\`${RECIPE_FENCE[ctx.language ?? "javascript"]}\n${ctx.profile.check.recipe}\n\`\`\`\n` : ""}`
    : ""
}
${fileRules(ctx)}
${
  problems.length > 0
    ? `
Your previous checks were run and had these problems; write corrected checks:
${problems.map((p) => `- ${p}`).join("\n")}
`
    : ""
}`;
}

export interface CandidateCheck {
  label: string;
  code: string;
  /** Path relative to the working copy, e.g. ".knyc-checks/s05-1.test.mjs" or "apps/api/.knyc-checks/…". */
  file: string;
  /** The package it runs in (#87); "." by default. */
  root?: string;
  /** Files it needs next to it, written with it (C#, #134: the checks' test project). */
  support?: { path: string; code: string }[];
}

/** Go (#132): a generated check's file in its package folder, and the suffix its names get. */
export const goCheckFile = (dir: string, stepId: string, attempt: number, index: number) =>
  `${dir === "." ? "" : `${dir}/`}knyc_${stepId}_${attempt}_${index}_test.go`;
const GO_CHECK_FILE = /(?:^|\/)knyc_(\w+?)_(\d+)_(\d+)_test\.go$/;
const goSuffix = (file: string) => {
  const m = GO_CHECK_FILE.exec(file);
  return m ? `_Knyc${m[1]}x${m[2]}x${m[3]}` : "_Knyc";
};

/**
 * Go (#132): a check's file shares its package with the project's code, the project's own tests
 * (when they're copied in) and the step's other checks, so every name it declares gets the
 * check's suffix (`TestCreate` → `TestCreate_Knycs05x1x2`), which `go test -run` then selects.
 * Its package clause is the package's.
 */
export function prepareGoCheck(code: string, file: string, packageName: string): string {
  const suffix = goSuffix(file);
  const declared = new Set<string>();
  for (const m of code.matchAll(/^func\s+(\w+)\s*[([]/gm)) declared.add(m[1]!);
  for (const m of code.matchAll(/^(?:var|const|type)\s+(\w+)/gm)) declared.add(m[1]!);
  for (const block of code.matchAll(/^(?:var|const|type)\s*\(\n([\s\S]*?)^\)/gm)) {
    for (const m of block[1]!.matchAll(/^\s+(\w+)/gm)) declared.add(m[1]!);
  }
  declared.delete("init");
  declared.delete("_");
  let out = code.replace(/^package\s+\w+/m, `package ${packageName}`);
  if (declared.size === 0) return out;
  // Strings and comments are matched first and kept; a name is renamed only in code, and not as a
  // field or method name (`x.name`).
  const names = [...declared].sort((x, y) => y.length - x.length).join("|");
  const token = new RegExp(`"(?:[^"\\\\\\n]|\\\\.)*"|\`[^\`]*\`|'(?:[^'\\\\\\n]|\\\\.)*'|//[^\\n]*|/\\*[\\s\\S]*?\\*/|(?<![\\w.])(${names})\\b`, "g");
  return out.replace(token, (match, name: string | undefined) => (name ? `${name}${suffix}` : match));
}

/** C# (#134): the test project KnYC adds for its checks, in the checks folder. */
export const CSHARP_CHECKS_PROJECT = "Knyc.Checks.csproj";
/** A generated C# check's file, and the namespace it gets. */
export const csharpCheckFile = (checksDir: string, stepId: string, attempt: number, index: number) => `${checksDir}/Knyc_${stepId}_${attempt}_${index}Tests.cs`;
const CSHARP_CHECK_FILE = /(?:^|\/)Knyc_(\w+?)_(\d+)_(\d+)Tests\.cs$/;
const csharpNamespace = (file: string) => {
  const m = CSHARP_CHECK_FILE.exec(file);
  return m ? `Knyc.Checks.${m[1]!.replace(/^(\d)/, "_$1")}x${m[2]}x${m[3]}` : "Knyc.Checks";
};

/**
 * C# (#134): every check of the test project builds together, so each gets a namespace of its
 * own (`Knyc.Checks.s05x1x2`), which `dotnet test --filter` then selects.
 */
export function prepareCsharpCheck(code: string, file: string): string {
  const ns = csharpNamespace(file);
  if (/^\s*namespace\s+[\w.]+/m.test(code)) return code.replace(/^(\s*namespace\s+)[\w.]+/m, `$1${ns}`);
  // File-scoped, after the usings (and an extern alias or a comment above them).
  const head = /^(?:\s*(?:\/\/[^\n]*|(?:global\s+)?using\s[^;\n]*;|extern\s+alias\s[^;\n]*;)[ \t]*\n)*/.exec(code)?.[0] ?? "";
  return `${head}${head && !head.endsWith("\n\n") ? "\n" : ""}namespace ${ns};\n\n${code.slice(head.length).replace(/^\n+/, "")}`;
}

export interface CsharpChecksProject {
  /** The tested project's .csproj, relative to the checks folder ("../src/Api/Api.csproj"). */
  reference: string;
  /** "10.0" → net10.0. */
  framework: string;
  /** Test packages and their versions: the project's test project's, else xUnit's defaults. */
  packages: Record<string, string>;
}

/** Versions for a solution without a test project. */
export const CSHARP_TEST_PACKAGES: Record<string, string> = {
  "Microsoft.NET.Test.Sdk": "17.14.1",
  xunit: "2.9.3",
  "xunit.runner.visualstudio": "3.1.4",
};

export function csharpChecksProject(project: CsharpChecksProject): string {
  const packages = Object.entries(project.packages)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, version]) => `    <PackageReference Include="${name}" Version="${version}" />`)
    .join("\n");
  return `<Project Sdk="Microsoft.NET.Sdk">
  <!-- KnYC's checks (#134): a test project next to the solution, removed after each run. -->
  <PropertyGroup>
    <TargetFramework>net${project.framework}</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <IsPackable>false</IsPackable>
    <IsTestProject>true</IsTestProject>
  </PropertyGroup>
  <ItemGroup>
${packages}
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="${project.reference.replace(/\//g, "\\")}" />
  </ItemGroup>
</Project>
`;
}

/** The command that runs a generated check, from its package folder: pytest for a Python one (#128), go test for a Go one (#132), dotnet test for a C# one (#134). */
export function checkCommand(check: Pick<CandidateCheck, "file" | "root">): string {
  const root = check.root ?? ".";
  const file = root === "." ? check.file : check.file.slice(root.length + 1);
  if (file.endsWith(".cs")) {
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
    return `dotnet test ${dir === "." ? "" : `${dir}/`}${CSHARP_CHECKS_PROJECT} --filter FullyQualifiedName~${csharpNamespace(file)}.`;
  }
  if (file.endsWith(".go")) {
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
    return `go test -count=1 -run ${goSuffix(file)} ./${dir === "." ? "" : dir}`.replace(/\.\/$/, ".");
  }
  return file.endsWith(".py") ? `${PYTEST} ${file}` : `node --test ${file}`;
}

/** Writes a check into the working copy and runs it in its package. */
export async function runCandidate(host: Host, workDir: string, check: CandidateCheck, timeoutMs?: number, database?: Database): Promise<CheckOutcome> {
  // dotnet test restores and builds the checks' project first (#134).
  timeoutMs ??= check.file.endsWith(".cs") ? 180_000 : 60_000;
  const path = joinPath(workDir, check.file);
  for (const file of check.support ?? []) await host.writeFile(joinPath(workDir, file.path), file.code);
  await host.writeFile(path, check.code);
  const cwd = !check.root || check.root === "." ? workDir : joinPath(workDir, check.root);
  // PORT=0: a server started by the project's own entry point gets a free port, never a busy one.
  const outcome = await runCommand(host, cwd, checkCommand(check), { timeoutMs, env: { PORT: "0" }, ...(database ? { database } : {}) });
  // Go (#132), C# (#134): a check left in its package would be compiled with the next one's.
  if (check.file.endsWith(".go") || check.file.endsWith(".cs")) await host.remove(path);
  return outcome;
}

/** A path from folder `from` to file `to`, both relative to the project, for an ESM import. */
export function relativeImport(from: string, to: string): string {
  const a = from.split("/").filter((p) => p && p !== ".");
  const b = to.split("/").filter((p) => p && p !== ".");
  let common = 0;
  while (common < a.length && common < b.length - 1 && a[common] === b[common]) common++;
  const up = a.length - common;
  return `${up === 0 ? "./" : "../".repeat(up)}${b.slice(common).join("/")}`;
}

const ERROR_LINE = /error|assert|expected|actual|received|not ok|cannot|does not|undefined|is not a function|ECONN|timed out/i;

/**
 * The lines that explain a failure. Node's runner prints the real error first and a long summary
 * after, so the tail alone hides the cause: error-looking lines come first, then the tail.
 */
export function failureExcerpt(outcome: CheckOutcome, max = 25): string {
  const lines = `${outcome.run?.stdout ?? ""}\n${outcome.run?.stderr ?? ""}\n${outcome.error ?? ""}`
    .split("\n")
    .map((l) => l.replace(/^#\s?/, "").trimEnd())
    .filter((l) => l.trim() && !/^\s+at\s/.test(l));
  // pytest (#128): its "E   …" lines say what went wrong; they come before the source lines.
  const important = [...lines.filter((l) => /^E\s/.test(l)), ...lines.filter((l) => ERROR_LINE.test(l))];
  const picked = [...new Set([...important.slice(0, max - 5), ...lines.slice(-5)])];
  return picked.slice(0, max).join("\n");
}

export interface Validation {
  check: CandidateCheck;
  passesAtStep: boolean;
  failsBefore: boolean;
  problem?: string;
}

/** What went wrong with a candidate, phrased for the model. */
export function describeProblem(label: string, atStep: CheckOutcome, before: CheckOutcome | null): string | undefined {
  if (atStep.status !== "pass") {
    return `"${label}" fails on the code right after the step, so it's wrong. Output:\n${failureExcerpt(atStep)}`;
  }
  if (before && before.status === "pass") {
    return `"${label}" also passes on the code before the step, so it doesn't test what the step adds`;
  }
  return undefined;
}

/** Asks for checks and parses the answer (one AI call; validation is done by the caller). */
export async function askForChecks(client: AiClient, ctx: StepContext, problems: string[]): Promise<GeneratedAnswer> {
  const result = await client.generate({
    role: "lessons",
    system: checksSystem(ctx.language),
    prompt: checksPrompt(ctx, problems),
    schema: generatedAnswer,
  });
  return result.data;
}
