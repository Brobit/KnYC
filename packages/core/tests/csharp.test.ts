import { describe, expect, it } from "vitest";
import {
  auditCheck,
  buildUnits,
  checkCommand,
  checkLanguageOf,
  checkSources,
  checksPrompt,
  csharpCheckFile,
  csharpChecksProject,
  dockerImageFor,
  dotnetEntryGuard,
  isCsharpEntry,
  fragileCheck,
  prepareCsharpCheck,
  reportFileFor,
  sliceSource,
  suiteCommand,
  type Check,
  type Graph,
  type GraphFile,
  type StepContext,
} from "../src/index.ts";

const source = `using Microsoft.Extensions.Options;
using Notes.Api.Domain;
using Notes.Api.Settings;
using Notes.Api.Storage;

namespace Notes.Api.Services;

/// <summary>The notes use cases.</summary>
public sealed class NoteService(INoteStore store, IOptions<NotesOptions> options)
{
    public Note Get(int id) => store.Find(id) ?? throw new NoteNotFoundException(id);

    public Note Create(NoteInput input) => store.Add(input.Normalized(options.Value.MaxTitleLength));
}
`;

const file = {
  path: "src/Notes.Api/Services/NoteService.cs",
  language: "csharp",
  loc: 14,
  test: false,
  parseErrors: false,
  namespace: "Notes.Api.Services",
  imports: [],
  exports: [],
  symbols: [
    { name: "NoteService", kind: "class", exported: true, startLine: 8, endLine: 14 },
    { name: "NoteService.Get", kind: "method", exported: true, startLine: 11, endLine: 11 },
    { name: "NoteService.Create", kind: "method", exported: true, startLine: 13, endLine: 13 },
  ],
} as unknown as GraphFile;

describe("C# (#134)", () => {
  const graph = { files: [file], edges: [], symbolEdges: [], cycles: [], layers: [[file.path]], external: {}, unresolved: [] } as unknown as Graph;
  const units = buildUnits(graph);

  it("makes a method a unit inside its class", () => {
    expect(units.byFile.get(file.path)).toEqual([`${file.path}#NoteService`, `${file.path}#NoteService.Get`, `${file.path}#NoteService.Create`]);
    expect(units.byId.get(`${file.path}#NoteService.Get`)!.parent).toBe(`${file.path}#NoteService`);
  });

  it("slices a file: usings of the project's namespaces with no file yet go, a library's stay", () => {
    const declared = ["Notes.Api.Domain", "Notes.Api.Settings"];
    const ctx = {
      fileExists: () => true,
      symbolExists: () => undefined,
      namespaceExists: (ns: string) => (ns.startsWith("Notes.Api") ? declared.includes(ns) : undefined),
    };
    const sliced = sliceSource(source, file, units.atoms, new Set([`${file.path}#NoteService`, `${file.path}#NoteService.Get`]), ctx);
    expect(sliced).toBe(`using Microsoft.Extensions.Options;
using Notes.Api.Domain;
using Notes.Api.Settings;

namespace Notes.Api.Services;

/// <summary>The notes use cases.</summary>
public sealed class NoteService(INoteStore store, IOptions<NotesOptions> options)
{
    public Note Get(int id) => store.Find(id) ?? throw new NoteNotFoundException(id);
}
`);
    // A static or alias using names a type: its namespace is what's before the type.
    const aliased = `using static Notes.Api.Storage.Ids;\nusing Clock = Notes.Api.Domain.Clock;\n${source.slice(source.indexOf("namespace"))}`;
    const out = sliceSource(aliased, file, units.atoms, new Set(units.byFile.get(file.path)), ctx);
    expect(out).not.toContain("using static Notes.Api.Storage.Ids;");
    expect(out).toContain("using Clock = Notes.Api.Domain.Clock;");
  });

  it("builds an app project as a library until its entry point is written", () => {
    const web = '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n';
    const guard = dotnetEntryGuard(web, "Program.cs", false)!;
    expect(guard).toContain("<PropertyGroup Condition=\"!Exists('$(MSBuildThisFileDirectory)Program.cs')\">");
    expect(guard).toContain("<OutputType>Library</OutputType>");
    // The project's own Directory.Build.targets above it still counts.
    expect(guard).toContain("GetPathOfFileAbove('Directory.Build.targets'");
    expect(dotnetEntryGuard(web.replace("Program.cs", ""), "App/Main.cs", false)).toContain("App\\Main.cs");
    expect(dotnetEntryGuard('<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>', "Program.cs", false)).not.toBeNull();
    // A library, or a folder with its own Directory.Build.targets: nothing changes.
    expect(dotnetEntryGuard('<Project Sdk="Microsoft.NET.Sdk"></Project>', "Program.cs", false)).toBeNull();
    expect(dotnetEntryGuard(web, "Program.cs", true)).toBeNull();
    expect(isCsharpEntry({ language: "csharp", symbols: [{ name: "Program", kind: "variable" }] })).toBe(true);
    expect(isCsharpEntry({ language: "csharp", symbols: [{ name: "App", kind: "class" }, { name: "App.Main", kind: "method" }] })).toBe(true);
    expect(isCsharpEntry({ language: "csharp", symbols: [{ name: "NoteService", kind: "class" }] })).toBe(false);
  });

  it("runs the solution's tests with a TRX report, in the .NET SDK image in Docker mode", () => {
    expect(suiteCommand("dotnet")).toBe('dotnet test --logger "trx;LogFileName=.knyc-report.trx" --results-directory .');
    expect(reportFileFor("dotnet")).toBe(".knyc-report.trx");
    expect(checkLanguageOf({ language: "csharp" })).toBe("csharp");
    expect(dockerImageFor([{ id: "dotnet", required: "10.0" }])).toBe("mcr.microsoft.com/dotnet/sdk:10.0");
    expect(dockerImageFor([{ id: "dotnet", required: "any" }])).toBe("mcr.microsoft.com/dotnet/sdk:10.0");
  });

  it("puts a generated check in a test project of its own, in a namespace that dotnet test selects", () => {
    const check = csharpCheckFile(".knyc-checks", "s05", 1, 2);
    expect(check).toBe(".knyc-checks/Knyc_s05_1_2Tests.cs");
    const code = prepareCsharpCheck(
      `using Notes.Api.Domain;
using Xunit;

public class NoteInputTests
{
    [Fact]
    public void Trims_the_title() => Assert.Equal("Read", new NoteInput(" Read ", "", null).Normalized(100).Title);
}
`,
      check,
    );
    expect(code).toBe(`using Notes.Api.Domain;
using Xunit;

namespace Knyc.Checks.s05x1x2;

public class NoteInputTests
{
    [Fact]
    public void Trims_the_title() => Assert.Equal("Read", new NoteInput(" Read ", "", null).Normalized(100).Title);
}
`);
    // The model's own namespace is replaced, file-scoped or not.
    expect(prepareCsharpCheck("using Xunit;\nnamespace Mine.Tests\n{\n}\n", check)).toContain("namespace Knyc.Checks.s05x1x2\n{");
    expect(checkCommand({ file: check, root: "." })).toBe("dotnet test .knyc-checks/Knyc.Checks.csproj --filter FullyQualifiedName~Knyc.Checks.s05x1x2.");
    const project = csharpChecksProject({ reference: "../src/Notes.Api/Notes.Api.csproj", framework: "10.0", packages: { xunit: "2.9.3", "Microsoft.NET.Test.Sdk": "17.14.1" } });
    expect(project).toContain("<TargetFramework>net10.0</TargetFramework>");
    expect(project).toContain('<ProjectReference Include="..\\src\\Notes.Api\\Notes.Api.csproj" />');
    expect(project.indexOf("Microsoft.NET.Test.Sdk")).toBeLessThan(project.indexOf('"xunit"'));
  });

  it("asks for xUnit checks, audits them, and finds the project's tests behind a check", () => {
    const ctx = {
      step: { id: "s05", title: "Validate input", goal: "NoteInput.Normalized trims the title" },
      diff: "+public NoteInput Normalized(int maxTitleLength)",
      importPaths: new Map([["src/Notes.Api/Domain/NoteInput.cs", "Notes.Api.Domain"]]),
      dependencies: ["xunit"],
      exports: new Map(),
      context: new Map(),
      language: "csharp",
      csharpProject: { name: "Notes.Api", web: true },
    } as unknown as StepContext;
    const prompt = checksPrompt(ctx);
    expect(prompt).toContain("Language: C# (write the checks with xUnit)");
    expect(prompt).toContain("references Notes.Api");
    expect(prompt).toContain("src/Notes.Api/Domain/NoteInput.cs → Notes.Api.Domain");
    expect(prompt).toContain("WebApplicationFactory<Program>");
    expect(auditCheck('[Fact]\npublic void X() { Assert.Equal(2, f()); }').kind).toBe("behavior");
    expect(auditCheck("[Fact]\npublic void X() { Assert.NotNull(new Store()); }").kind).toBe("trivial");
    expect(fragileCheck('var client = new HttpClient { BaseAddress = new Uri("http://localhost:5000") };', "csharp")).toHaveLength(1);
    expect(fragileCheck('typeof(Store).GetField("_notes", BindingFlags.NonPublic | BindingFlags.Instance)', "csharp")).toHaveLength(1);
    expect(fragileCheck("using var factory = new WebApplicationFactory<Program>();", "csharp")).toEqual([]);

    const tests = new Map([["tests/Api.Tests/NoteInputTests.cs", "public class NoteInputTests\n{\n    [Theory]\n    [InlineData(\"\")]\n    public void Refuses_a_bad_title(string title) { }\n}\n"]]);
    const repo = { label: "Refuses_a_bad_title", origin: "repo", spec: { kind: "test", filter: ["NoteInputTests › Refuses_a_bad_title"], files: [] } } as unknown as Check;
    const generated = { label: "trims", origin: "generated", spec: { kind: "test", filter: [], files: [".knyc-checks/Knyc.Checks.csproj", check()] } } as unknown as Check;
    const sources = checkSources([repo, generated], new Map([[".knyc-checks/Knyc.Checks.csproj", "<Project />"], [check(), "[Fact] …"]]), tests);
    expect(sources.map((s) => s.file)).toEqual(["tests/Api.Tests/NoteInputTests.cs", check()]);
  });
});

const check = () => csharpCheckFile(".knyc-checks", "s05", 1, 1);
