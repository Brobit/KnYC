import { describe, expect, it } from "vitest";
import {
  auditCheck,
  buildUnits,
  checkCommand,
  checkLanguageOf,
  checksPrompt,
  dockerImageFor,
  fragileCheck,
  goCheckFile,
  prepareGoCheck,
  sliceSource,
  suiteCommand,
  type Graph,
  type GraphFile,
  type StepContext,
} from "../src/index.ts";

const source = `package api

import (
	"encoding/json"
	"net/http"
	"strconv"

	"example.com/notes/internal/notes"
)

// Handlers answer the notes routes.
type Handlers struct {
	store notes.Store
}

func (h *Handlers) list(w http.ResponseWriter, r *http.Request) {
	_ = json.NewEncoder(w).Encode(h.store.List())
}

// noteID reads the id ("abc" is not one).
func noteID(r *http.Request) (int, error) {
	return strconv.Atoi(r.PathValue("id"))
}
`;

const file = {
  path: "internal/api/handlers.go",
  language: "go",
  loc: 24,
  test: false,
  parseErrors: false,
  imports: [
    { specifier: "encoding/json", package: "encoding/json", names: ["json"], typeOnly: false, reexport: false, module: true },
    { specifier: "net/http", package: "net/http", names: ["http"], typeOnly: false, reexport: false, module: true },
    { specifier: "strconv", package: "strconv", names: ["strconv"], typeOnly: false, reexport: false, module: true },
    { specifier: "example.com/notes/internal/notes", resolved: "internal/notes/store.go", names: ["notes"], typeOnly: false, reexport: false, module: true },
    { specifier: "example.com/notes/internal/notes", resolved: "internal/notes/note.go", names: ["notes"], typeOnly: false, reexport: false, module: true },
  ],
  exports: ["Handlers"],
  symbols: [
    { name: "Handlers", kind: "class", exported: true, startLine: 12, endLine: 14 },
    { name: "Handlers.list", kind: "method", exported: false, startLine: 16, endLine: 18 },
    { name: "noteID", kind: "function", exported: false, startLine: 21, endLine: 23 },
  ],
} as unknown as GraphFile;

describe("Go (#132)", () => {
  const graph = { files: [file], edges: [], symbolEdges: [], cycles: [], layers: [[file.path]], external: {}, unresolved: [] } as unknown as Graph;
  const units = buildUnits(graph);

  it("makes a method its own unit, with no parent to be removed with", () => {
    expect(units.byFile.get(file.path)).toEqual(["internal/api/handlers.go#Handlers", "internal/api/handlers.go#Handlers.list", "internal/api/handlers.go#noteID"]);
    expect(units.byId.get("internal/api/handlers.go#Handlers.list")!.parent).toBeUndefined();
  });

  it("slices a file: imports it no longer uses go, and packages with no file yet", () => {
    const ctx = (exists: string[]) => ({ fileExists: (p: string) => exists.includes(p), symbolExists: () => undefined });
    // Only noteID: json, and the notes package (used by the type), go; so does the type's comment.
    const onlyNoteID = sliceSource(source, file, units.atoms, new Set(["internal/api/handlers.go#noteID"]), ctx(["internal/notes/store.go"]));
    expect(onlyNoteID).toBe(`package api

import (
	"net/http"
	"strconv"
)

// noteID reads the id ("abc" is not one).
func noteID(r *http.Request) (int, error) {
	return strconv.Atoi(r.PathValue("id"))
}
`);
    // The type before its package exists: the import goes, though the type still names it (the
    // graph never orders it so; the slicer only refuses to point at a missing package).
    const early = sliceSource(source, file, units.atoms, new Set(["internal/api/handlers.go#Handlers"]), ctx([]));
    expect(early).not.toContain("example.com/notes/internal/notes");
    expect(early).not.toContain("import");
    // A name in a comment or a string isn't a use.
    const withComment = sliceSource(source.replace("// noteID reads", "// json: noteID reads"), file, units.atoms, new Set(["internal/api/handlers.go#noteID"]), ctx(["internal/notes/store.go"]));
    expect(withComment).not.toContain('"encoding/json"');
  });

  it("runs the module's tests with a JSON report, in a Go image in Docker mode", () => {
    expect(suiteCommand("go")).toBe("go test -json ./... > .knyc-report.json");
    expect(checkLanguageOf({ language: "go" })).toBe("go");
    expect(dockerImageFor([{ id: "go", required: "1.26" }])).toBe("golang:1.26-alpine");
    expect(dockerImageFor([{ id: "go", required: "any" }])).toBe("golang:1-alpine");
    expect(dockerImageFor([{ id: "go", required: "1.26" }, { id: "node", required: "any" }])).toBe("node:22-slim");
  });

  it("puts a generated check in its package, with names of its own that go test selects", () => {
    const file = goCheckFile("internal/notes", "s05", 1, 2);
    expect(file).toBe("internal/notes/knyc_s05_1_2_test.go");
    const code = prepareGoCheck(
      `package notes_test

import "testing"

type fixture struct{ n int }

func newStore() *MemoryStore { return NewMemoryStore() }

func TestCreate(t *testing.T) {
	s := newStore()
	if got := s.Create(Input{Title: "TestCreate"}); got.ID != 1 {
		t.Fatalf("got %d, want 1", got.ID)
	}
	_ = fixture{n: 1}
}
`,
      file,
      "notes",
    );
    expect(code).toContain("package notes\n");
    expect(code).toContain("func TestCreate_Knycs05x1x2(t *testing.T)");
    expect(code).toContain("func newStore_Knycs05x1x2() *MemoryStore");
    expect(code).toContain("s := newStore_Knycs05x1x2()");
    expect(code).toContain("type fixture_Knycs05x1x2 struct");
    // Not the project's names, fields, or text in strings.
    expect(code).toContain("NewMemoryStore()");
    expect(code).toContain('Input{Title: "TestCreate"}');
    expect(code).toContain("fixture_Knycs05x1x2{n: 1}");
    expect(checkCommand({ file, root: "." })).toBe("go test -count=1 -run _Knycs05x1x2 ./internal/notes");
    expect(checkCommand({ file: "svc/knyc_s01_1_1_test.go", root: "svc" })).toBe("go test -count=1 -run _Knycs01x1x1 .");
  });

  it("asks for go test checks in the step's package, and audits them", () => {
    const ctx = {
      step: { id: "s05", title: "Validate input", goal: "Input.Validate trims the title" },
      diff: "+func (in Input) Validate(max int) (Input, error) {",
      importPaths: new Map([["internal/config/config.go", "example.com/notes/internal/config"]]),
      dependencies: [],
      exports: new Map(),
      context: new Map(),
      language: "go",
      goPackage: { dir: "internal/notes", name: "notes" },
    } as unknown as StepContext;
    const prompt = checksPrompt(ctx);
    expect(prompt).toContain("Language: Go (write the checks with go test)");
    expect(prompt).toContain("package `notes` (folder internal/notes)");
    expect(prompt).toContain('internal/config/config.go → "example.com/notes/internal/config"');
    expect(auditCheck('func TestX(t *testing.T) {\n\tif got := f(); got != 2 {\n\t\tt.Fatalf("got %d", got)\n\t}\n}\n').kind).toBe("behavior");
    expect(auditCheck("func TestX(t *testing.T) {\n\tif f == nil {\n\t\tt.Fatal(\"missing\")\n\t}\n}\n").kind).toBe("trivial");
    expect(fragileCheck('go http.ListenAndServe(":8080", h)', "go")).toHaveLength(1);
    expect(fragileCheck("srv := httptest.NewServer(h)", "go")).toEqual([]);
  });
});
