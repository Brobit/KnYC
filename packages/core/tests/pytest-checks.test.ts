import { describe, expect, it } from "vitest";
import {
  auditCheck,
  checkCommand,
  checkLanguageOf,
  checkSources,
  checksPrompt,
  checksSystem,
  failureExcerpt,
  fenceOf,
  fragileCheck,
  goalPrompt,
  knycPaths,
  languageLabel,
  mapTests,
  pythonModule,
  reportFileFor,
  runStepChecks,
  suiteCommand,
  suitesOf,
  type Check,
  type CheckCommand,
  type CheckOutcome,
  type Scan,
  type WorkspaceFiles,
} from "../src/index.ts";

describe("pytest suites (#128)", () => {
  it("run through the venv's Python with a JUnit report, past files that can't load yet", () => {
    const command = suiteCommand("pytest")!;
    expect(command).toMatch(/^python -B -m pytest /);
    expect(command).toContain("--continue-on-collection-errors");
    expect(command).toContain("-o junit_family=xunit1 --junitxml=.knyc-report.xml");
    expect(command).toContain("-p no:cacheprovider");
    expect(reportFileFor("pytest")).toBe(".knyc-report.xml");
    expect(reportFileFor("vitest")).toBe(".knyc-report.json");
    const scan = { testRunners: [{ runner: "pytest", root: "." }] } as unknown as Scan;
    expect(suitesOf(scan)).toEqual([{ root: ".", runner: "pytest", command, report: ".knyc-report.xml", isolated: `${command} --noconftest` }]);
  });

  it("run once for the learner, reading the XML report", async () => {
    const path = "fastapi-notes";
    const stored = new Map<string, string>([[knycPaths(path).testFile("tests/test_store.py"), "def test_counts_tags(): ..."]]);
    const files: WorkspaceFiles = {
      read: async (p) => stored.get(p) ?? Promise.reject(new Error(`no ${p}`)),
      write: async (p, c) => void stored.set(p, c),
      remove: async (p) => void stored.delete(p),
      exists: async (p) => stored.has(p),
    };
    const asked: CheckCommand[] = [];
    const run = async (request: CheckCommand): Promise<CheckOutcome> => {
      asked.push(request);
      return {
        status: "fail",
        run: { exitCode: 1, timedOut: false, durationMs: 5, stdout: "", stderr: "", truncated: false },
        tests: {
          success: false,
          passed: 1,
          failed: 1,
          skipped: 0,
          tests: [
            { file: "tests/test_store.py", name: "test_counts_tags", status: "pass", durationMs: 1 },
            { file: "tests/test_store.py", name: "TestStore › test_full", status: "fail", durationMs: 1, failure: { message: "assert 3 == 2", expected: "2", actual: "3" } },
          ],
        },
      };
    };
    const repo = (id: string, name: string): Check => ({
      schemaVersion: 1,
      id,
      stepId: "s01",
      label: name,
      origin: "repo",
      timeoutMs: 120_000,
      spec: { kind: "test", root: ".", runner: "pytest", command: suiteCommand("pytest")!, filter: [name], files: [] },
    });
    const runs = await runStepChecks({ checks: [repo("c1", "test_counts_tags"), repo("c2", "TestStore › test_full")], pathId: path, files, run, testFiles: ["tests/test_store.py"] });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.report).toBe(".knyc-report.xml");
    expect(runs.map((r) => r.status)).toEqual(["pass", "fail"]);
    expect(runs[1]!.failures[0]).toMatchObject({ message: "assert 3 == 2", file: "tests/test_store.py" });
    expect(stored.has("tests/test_store.py")).toBe(false);
  });
});

describe("generated pytest checks (#128)", () => {
  const step = {
    id: "s05",
    index: 4,
    title: "Store notes",
    goal: "NotesStore.add returns the note with an id",
    concepts: [],
    introduces: [{ unit: "app/store.py#NotesStore", kind: "class" as const, change: "add" as const }],
    dependsOn: [],
    checkIds: [],
    estimatedMinutes: 30,
    prep: "planned" as const,
  };

  it("are pytest modules importing the source modules, with Python's rules", () => {
    const prompt = checksPrompt({
      step,
      diff: "+class NotesStore:",
      importPaths: new Map([["app/store.py", "app.store"]]),
      dependencies: ["fastapi", "pytest", "httpx"],
      exports: new Map([["app/store.py", ["class NotesStore (methods: add)"]]]),
      context: new Map([["app/models.py", "class NoteIn(BaseModel): ..."]]),
      language: "python",
    });
    expect(prompt).toContain("Language: Python");
    expect(prompt).toContain("app/store.py → app.store");
    expect(prompt).toContain("pytest");
    expect(prompt).toContain("```python\nclass NoteIn");
    expect(prompt).toContain("TestClient");
    expect(prompt).not.toContain("ESM");
    expect(prompt).not.toContain("node --test");
    expect(checksSystem("python")).toContain("pytest");
    expect(checksSystem()).toContain("Node's built-in test runner");
  });

  it("run with pytest from their package", () => {
    expect(checkCommand({ file: ".knyc-checks/test_s05_1_1.py" })).toBe("python -B -m pytest -q -p no:cacheprovider -p no:warnings .knyc-checks/test_s05_1_1.py");
    expect(checkCommand({ root: "api", file: "api/.knyc-checks/test_s05_1_1.py" })).toBe("python -B -m pytest -q -p no:cacheprovider -p no:warnings .knyc-checks/test_s05_1_1.py");
  });

  it("are audited for what they assert and what makes them fragile", () => {
    const behavior = "from app.store import NotesStore\n\ndef test_add():\n    store = NotesStore()\n    assert store.add('a').id == 1\n";
    expect(auditCheck(behavior)).toEqual({ kind: "behavior", assertions: 1, existenceOnly: 0 });
    const existence = "import app.store as s\n\ndef test_exists():\n    assert callable(s.NotesStore)\n    assert hasattr(s, 'NotesStore')\n    assert s.NotesStore is not None\n";
    expect(auditCheck(existence)).toEqual({ kind: "trivial", assertions: 3, existenceOnly: 3 });
    expect(auditCheck("def test_full():\n    with pytest.raises(StoreFull):\n        store.add(x)\n").kind).toBe("behavior");

    expect(fragileCheck("def test_x():\n    store = NotesStore()\n    store._now = 5\n", "python")).toEqual([expect.stringContaining("it sets store._now from outside")]);
    expect(fragileCheck("uvicorn.run(app, port=8000)", "python")).toEqual([expect.stringContaining("fixed port")]);
    expect(fragileCheck("httpx.get('http://localhost:8000/notes')", "python")).toHaveLength(1);
    expect(fragileCheck("client = TestClient(app)\nassert client.get('/health').status_code == 200\n", "python")).toEqual([]);
  });
});

describe("language in prompts (#128)", () => {
  it("names and fences the language of the files", () => {
    expect(languageLabel(["app/store.py", "app/main.py", "README.md"])).toBe("Python");
    expect(languageLabel(["src/a.ts", "src/b.tsx", "src/c.js"])).toBe("TypeScript");
    expect(languageLabel(["Dockerfile"])).toBeNull();
    expect(fenceOf("tests/test_api.py")).toBe("python");
    expect(fenceOf(".knyc-checks/s01-1-1.test.mjs")).toBe("js");
    expect(pythonModule("app/routes/notes.py")).toBe("app.routes.notes");
    expect(pythonModule("app/routes/__init__.py")).toBe("app.routes");
    expect(checkLanguageOf({ language: "python" })).toBe("python");
    expect(checkLanguageOf(undefined)).toBe("javascript");
    const goal = goalPrompt({ id: "s05", title: "Store notes", goal: "g" }, [{ label: "adds", file: ".knyc-checks/test_s05_1_1.py", code: "def test_add(): ..." }]);
    expect(goal).toContain("```python\ndef test_add");
  });

  it("finds the project's pytest file behind a repo check", () => {
    const check: Check = {
      schemaVersion: 1,
      id: "c1",
      stepId: "s01",
      label: "counts tags",
      origin: "repo",
      timeoutMs: 1000,
      spec: { kind: "test", root: ".", runner: "pytest", command: "x", filter: ["TestStore › test_counts_tags"], files: [] },
    };
    const tests = new Map([
      ["tests/test_store.py", "class TestStore:\n    def test_counts_tags(self):\n        ..."],
      ["tests/test_api.py", "def test_health(client): ..."],
    ]);
    expect(checkSources([check], new Map(), tests).map((s) => s.file)).toEqual(["tests/test_store.py"]);
  });
});

describe("pytest without the conftest (#128)", () => {
  const run = (stepId: string | null, results: Record<string, "pass" | "fail">, isolated?: Record<string, "pass" | "fail">) => ({
    stepId,
    tag: stepId ?? "s00",
    built: true,
    results: new Map(Object.entries(results)),
    ...(isolated ? { isolated: new Map(Object.entries(isolated)) } : {}),
  });

  it("maps a test to the earlier step it passes at without the conftest, and says so", () => {
    const store = "tests/test_store.py › test_counts_tags";
    const api = "tests/test_api.py › test_health";
    const mapping = mapTests([
      run(null, {}, {}),
      run("s01", {}, { [store]: "fail", [api]: "fail" }),
      run("s02", {}, { [store]: "pass", [api]: "fail" }),
      // The app exists: the conftest loads, no isolated run.
      run("s03", { [store]: "pass", [api]: "pass" }),
    ]);
    expect([...mapping.byStep]).toEqual([
      ["s03", [api]],
      ["s02", [store]],
    ]);
    expect(mapping.isolated).toEqual([store]);
  });

  it("keeps the normal command when the test passes as early with the conftest", () => {
    const store = "tests/test_store.py › test_counts_tags";
    const mapping = mapTests([run(null, {}, {}), run("s01", { [store]: "pass" }, { [store]: "pass" })]);
    expect([...mapping.byStep]).toEqual([["s01", [store]]]);
    expect(mapping.isolated).toBeUndefined();
  });
});

describe("pytest failure excerpts (#128)", () => {
  it("lead with pytest's E lines and the failed test", () => {
    const stdout = [
      "F                                                                        [100%]",
      "=================================== FAILURES ===================================",
      "___________________________________ test_add ___________________________________",
      "",
      "    def test_add():",
      "        store = NotesStore(max_notes=2)",
      ">       assert store.add(NoteIn(text='a')).id == 1",
      "E       AttributeError: 'NotesStore' object has no attribute 'add'",
      "",
      ".knyc-checks/test_s14_1_1.py:6: AttributeError",
      "=========================== short test summary info ============================",
      "FAILED .knyc-checks/test_s14_1_1.py::test_add - AttributeError: 'NotesStore' object has no attribute 'add'",
      "1 failed in 0.05s",
    ].join("\n");
    const excerpt = failureExcerpt({ status: "fail", run: { exitCode: 1, timedOut: false, durationMs: 50, stdout, stderr: "", truncated: false } });
    expect(excerpt.split("\n")[0]).toBe("E       AttributeError: 'NotesStore' object has no attribute 'add'");
    expect(excerpt).toContain("FAILED .knyc-checks/test_s14_1_1.py::test_add");
    expect(excerpt).toContain("1 failed in 0.05s");
  });
});
