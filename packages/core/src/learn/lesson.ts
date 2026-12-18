// The lesson of a step (#62, design/02 ⑨, decision D3): generated the first time the learner opens
// the step, then kept in `.knyc/lessons/`. The model sees the original's change for the step (the
// reference diff) and the step's checks, so it can state every contract they rely on (names,
// signatures, constructor parameters, exact responses, #66), and is told not to hand over the code
// itself: rebuilding it is the learner's job (hints and reveal come later, #63).

import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import type { Summaries } from "../pipeline/summaries.ts";
import type { Profile } from "../profiles/index.ts";
import type { Check } from "../schemas/check.ts";
import type { ModelRef } from "../schemas/common.ts";
import type { LearningPath } from "../schemas/learning-path.ts";
import { lesson as lessonSchema, type Lesson } from "../schemas/lesson.ts";
import { fenceOf, languageLabel } from "../pipeline/language.ts";

export const LESSON_SYSTEM = `You are the teacher in KnYC, an app where developers learn a real codebase by rebuilding it from an empty folder, one step at a time, until the step's checks pass.
You write the lesson for one step: what to build, why, and how it fits the project. You know the original code of the step, but you never hand it over: the learner writes it.`;

export const lessonAnswer = z.object({
  /** Markdown, 150–350 words. */
  explanation: z.string().min(80),
  /** One sentence: where this step's code sits in the architecture. */
  architectureNote: z.string().min(1),
});
export type LessonAnswer = z.infer<typeof lessonAnswer>;

/** The reference diff is cut here: enough for a step, bounded for the prompt. */
const MAX_DIFF = 16_000;
/** The same for the checks' code, all files together. */
const MAX_CHECKS = 12_000;

/** One check of the step as the teacher sees it: what it's called and the test code it runs. */
export interface CheckSource {
  label: string;
  /** The generated test file, or the project's test file that holds the test. */
  file: string;
  code: string;
}

export interface LessonInput {
  projectName: string;
  path: LearningPath;
  stepId: string;
  summaries: Summaries;
  /** The original's change for this step: `git diff R_(k-1) R_k`. */
  diff: string;
  /**
   * The step's checks. Without them the lesson can't know what they rely on beyond the goal: the
   * alpha run (#66, design/09) found a clock in a constructor, a `/health` body and a startup log
   * line that only the checks named.
   */
  checks?: CheckSource[];
  /** The project's framework profile: architecture notes worth explaining (#85). */
  profile?: Profile;
  /** What the project runs on and its commands (#136): the first lesson says how to get started. */
  toolchain?: Toolchain;
}

/** The project's toolchain as the learner meets it: "Python 3.12", `pip install -e ".[dev]"`, `pytest`. */
export interface Toolchain {
  /** "Node.js 22", "Python 3.12", "Go 1.26", ".NET SDK 10.0". */
  name: string;
  install?: string;
  test?: string;
}

const TOOLCHAIN_NAMES: Record<string, string> = { node: "Node.js", python: "Python", go: "Go", dotnet: ".NET SDK" };

/** The first package's toolchain and commands, from the scan (#136); undefined without a package. */
export function toolchainOf(scan: {
  packages: { language?: string }[];
  commands: { install?: string | null; test?: string | null }[];
  toolchains: { id: string; required: string }[];
}): Toolchain | undefined {
  const pkg = scan.packages[0];
  if (!pkg) return undefined;
  const id = pkg.language === "python" ? "python" : pkg.language === "go" ? "go" : pkg.language === "csharp" ? "dotnet" : "node";
  const version = scan.toolchains.find((t) => t.id === id)?.required.replace(/^[^\d]*/, "");
  const commands = scan.commands[0];
  return {
    name: `${TOOLCHAIN_NAMES[id]}${version ? ` ${version}` : ""}`,
    ...(commands?.install ? { install: commands.install } : {}),
    ...(commands?.test ? { test: commands.test } : {}),
  };
}

const TEST_TITLE = /\b(?:it|test)\s*\(\s*(["'`])(.+?)\1/g;
/** pytest (#128): `def test_x(`; a check's filter is "test_x" or "Class › test_x". */
const PYTEST_TITLE = /^\s*(?:async\s+)?def\s+()(test_\w*)\s*\(/gm;
/** go test (#132): `func TestX(t *testing.T)`. */
const GO_TEST_TITLE = /^func\s+()(Test\w*)\s*\(/gm;
/** xUnit (#134): a `[Fact]` or `[Theory]` method; the check's name is "Class › Method". */
const XUNIT_TITLE = /\[(?:Fact|Theory)\b[^\]]*\](?:\s*\[[^\]]*\])*\s*public\s+(?:async\s+)?(?:void|Task)\s+()(\w+)\s*\(/g;

/**
 * The code behind a step's checks: a generated check's own file, or the project's test file whose
 * test the check selects (its filter is the full name, e.g. "NotesStore filters by tag", ending
 * with the `it(…)` title). Each file once.
 */
export function checkSources(checks: Check[], generated: Map<string, string>, testFiles: Map<string, string>): CheckSource[] {
  const sources: CheckSource[] = [];
  const seen = new Set<string>();
  const add = (label: string, file: string, code: string | undefined) => {
    if (code === undefined || seen.has(file)) return;
    seen.add(file);
    sources.push({ label, file, code });
  };
  for (const check of checks) {
    if (check.spec.kind === "ui") {
      for (const file of check.spec.files) add(check.label, file, generated.get(file));
      continue;
    }
    if (check.spec.kind !== "test") continue;
    if (check.origin === "generated") {
      // The checks' C# test project (#134) says nothing about the step.
      for (const file of check.spec.files) if (!file.endsWith(".csproj")) add(check.label, file, generated.get(file));
      continue;
    }
    for (const [file, code] of testFiles) {
      const titles = [...code.matchAll(file.endsWith(".py") ? PYTEST_TITLE : file.endsWith(".go") ? GO_TEST_TITLE : file.endsWith(".cs") ? XUNIT_TITLE : TEST_TITLE)].map((m) => m[2]!);
      if (check.spec.filter.some((name) => titles.some((title) => name === title || name.endsWith(` ${title}`)))) add(check.label, file, code);
    }
  }
  return sources;
}

function checksSection(checks: CheckSource[]): string {
  let left = MAX_CHECKS;
  const parts: string[] = [];
  for (const check of checks) {
    if (left <= 0) {
      parts.push("… (more checks, cut)");
      break;
    }
    const code = check.code.length > left ? `${check.code.slice(0, left)}\n… (cut)` : check.code;
    left -= code.length;
    parts.push(`"${check.label}" runs ${check.file}:\n\`\`\`${fenceOf(check.file)}\n${code}\n\`\`\``);
  }
  return parts.join("\n\n");
}

/** The project, the path so far, the step and the original's change: what lessons and hints start from. */
export function stepContext(input: LessonInput): string {
  const { path, summaries } = input;
  const index = path.steps.findIndex((s) => s.id === input.stepId);
  const step = path.steps[index]!;
  const milestone = path.milestones.find((m) => m.stepIds.includes(step.id));
  const files = new Set(step.introduces.map((u) => u.unit.split("#")[0]!));
  const roles = summaries.files.filter((f) => files.has(f.path));
  const diff = input.diff.length > MAX_DIFF ? `${input.diff.slice(0, MAX_DIFF)}\n… (cut)` : input.diff;

  return `# Project
${input.projectName}: ${summaries.project.purpose}
Architecture: ${summaries.project.architecture}${
    input.profile && input.profile.lessonHints.length > 0
      ? `\n\n# ${input.profile.label} notes (use them where this step meets them)\n${input.profile.lessonHints.map((h) => `- ${h}`).join("\n")}`
      : ""
  }

# Path so far
${path.steps
  .slice(0, index)
  .map((s) => `- ${s.id} ${s.title} (done)`)
  .join("\n") || "- (this is the first step)"}

# This step: ${step.id} "${step.title}"${milestone ? ` (milestone "${milestone.title}": ${milestone.summary})` : ""}
Goal: ${step.goal}
Concepts: ${step.concepts.join(", ") || "-"}
Files: ${[...files].join(", ")}${languageLabel(files) ? `\nLanguage: ${languageLabel(files)}` : ""}${
    input.toolchain
      ? `\nToolchain: ${input.toolchain.name}${input.toolchain.install ? `; installs with \`${input.toolchain.install}\`` : ""}${input.toolchain.test ? `; tests run with \`${input.toolchain.test}\`` : ""}`
      : ""
  }
${roles.map((f) => `- ${f.path}: ${f.role}. ${f.summary}`).join("\n")}

# The original's change for this step (for you only)
\`\`\`diff
${diff}
\`\`\`${
    input.checks && input.checks.length > 0
      ? `

# The checks the learner's code must pass (for you only)
${checksSection(input.checks)}`
      : ""
  }`;
}

export function lessonPrompt(input: LessonInput): string {
  return `${stepContext(input)}

Write the lesson as JSON:
- "explanation": Markdown, 150 to 350 words, talking to the learner ("you"). Say what to build and why, which files to create or change, and what each piece must do. Use the exact names of the functions, classes, methods, routes and files from the change, since the checks call them. Write in the project's language and its conventions: any example, name or command is in that language and its toolchain's, never another's (no npm for a Python, Go or C# project). Explain the concepts the step introduces in a sentence or two each.
- End the explanation with a "**What the checks expect**" list: every contract the checks rely on that the learner can't guess from the goal. Exact signatures and parameter order, constructor parameters (a clock or a store passed in), status codes, exact response bodies, text the checks read from the output, environment variables. Say what, not how: never the step's logic.
- Never paste the original's code or a near copy of it. A snippet of at most 3 lines is fine only to show how a library API is called, never the step's own logic.
${
    input.path.steps[0]?.id === input.stepId && input.toolchain
      ? `- This is the learner's first step: start the explanation with a short "**Before you start**" paragraph: install ${input.toolchain.name} if it isn't installed yet${input.toolchain.install ? `, then \`${input.toolchain.install}\` installs the dependencies` : ""}${input.toolchain.test ? `, and \`${input.toolchain.test}\` runs the tests` : ""}. The terminal and the Run panel run these commands.\n`
      : ""
  }- "architectureNote": one sentence on where this code fits ("Used by …", "Called from …").`;
}

export async function generateLesson(client: AiClient, input: LessonInput, options: { model: ModelRef; now?: Date }): Promise<Lesson> {
  const result = await client.generate({ role: "lessons", system: LESSON_SYSTEM, prompt: lessonPrompt(input), schema: lessonAnswer });
  return lessonSchema.parse({
    schemaVersion: 1,
    stepId: input.stepId,
    generatedWith: options.model,
    at: (options.now ?? new Date()).toISOString(),
    explanation: result.data.explanation,
    architectureNote: result.data.architectureNote,
    hints: [],
    chat: [],
  });
}
