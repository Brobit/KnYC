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
  extractContracts,
  profileFor,
  profileForTrack,
  trackOf,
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

describe("ASP.NET Core and EF Core profiles (#135)", () => {
  it("places the app's files and EF Core's, and runs the app on its port", () => {
    const backend = profileForTrack(["aspnetcore 10.0", "efcore 10.0.16"], "backend");
    const database = profileForTrack(["aspnetcore 10.0", "efcore 10.0.16"], "database");
    expect(profileFor(["aspnetcore 10.0", "efcore 10.0.16"]).id).toBe("aspnetcore");
    expect(backend).toMatchObject({ id: "aspnetcore", kind: "backend", run: { portEnv: "ASPNETCORE_HTTP_PORTS", readyPaths: ["/health", "/"], port: 5000 } });
    expect(database).toMatchObject({ id: "efcore", kind: "database" });
    expect(backend.check.hints.join(" ")).toContain("WebApplicationFactory<Program>");
    expect(database.check.recipe).toContain("db.Database.Migrate();");
    const paths = ["Notes.Api.csproj", "appsettings.json", "Program.cs", "Endpoints/NoteEndpoints.cs", "Data/NotesDbContext.cs", "Infrastructure/ShopDbContext.cs", "Migrations/20261218124818_Initial.cs", "Dockerfile"];
    expect(Object.fromEntries(paths.map((p) => [p, trackOf(backend, p)]))).toEqual({
      "Notes.Api.csproj": "setup",
      "appsettings.json": "setup",
      "Program.cs": "backend",
      "Endpoints/NoteEndpoints.cs": "backend",
      "Data/NotesDbContext.cs": "database",
      "Infrastructure/ShopDbContext.cs": "database",
      "Migrations/20261218124818_Initial.cs": "database",
      Dockerfile: "deployment",
    });
  });

  it("gives the check writer the recipe in the checks' language", () => {
    const ctx = {
      step: { id: "s05", title: "Store notes", goal: "EfNoteStore keeps notes" },
      diff: "",
      importPaths: new Map(),
      dependencies: [],
      exports: new Map(),
      context: new Map(),
      language: "csharp",
      profile: profileForTrack(["aspnetcore", "efcore"], "database"),
    } as unknown as StepContext;
    expect(checksPrompt(ctx)).toContain("```csharp\nusing Microsoft.EntityFrameworkCore;");
    // SQLAlchemy's (Python) is given too now.
    const python = { ...ctx, language: "python", profile: profileForTrack(["flask", "sqlalchemy"], "database") } as unknown as StepContext;
    expect(checksPrompt(python)).toContain("```python\nfrom alembic import command");
  });

  it("reads minimal API routes with their groups, controller actions, configuration and EF tables", () => {
    const sources = new Map([
      [
        "Endpoints/NoteEndpoints.cs",
        'var notes = app.MapGroup("/notes");\nnotes.MapGet("/", List);\nnotes.MapGet("/{id:int}", Get);\nvar tags = notes.MapGroup("tags/");\ntags.MapPost("", Tag);\napp.MapGet("/health", () => "ok");\n',
      ],
      ["Controllers/OrdersController.cs", '[ApiController]\n[Route("api/[controller]")]\npublic class OrdersController : ControllerBase\n{\n    [HttpGet]\n    public IActionResult List() => Ok();\n    [HttpPost("{id}/pay")]\n    public IActionResult Pay(int id) => Ok();\n}\n'],
      ["Program.cs", 'var url = builder.Configuration["Shop:Url"];\nvar cs = builder.Configuration.GetConnectionString("Notes");\nvar key = Environment.GetEnvironmentVariable("SHOP_KEY");\n'],
      ["Migrations/1_Initial.cs", 'migrationBuilder.CreateTable(\n    name: "Notes",\n    columns: table => new\n    {\n        Id = table.Column<int>(type: "INTEGER", nullable: false),\n        Title = table.Column<string>(type: "TEXT", nullable: false)\n    },\n    constraints: table => { });\n'],
      ["Migrations/2_Tags.cs", 'migrationBuilder.AddColumn<string>(\n    name: "Tags",\n    table: "Notes",\n    type: "TEXT");\n'],
    ]);
    const files = Object.fromEntries([...sources.keys()].map((p) => [p, p.startsWith("Migrations/") ? ("database" as const) : ("backend" as const)]));
    expect(extractContracts(sources, { files, leftovers: [], contracts: [] }).map((c) => c.contract)).toEqual([
      { kind: "http", method: "GET", path: "/notes" },
      { kind: "http", method: "GET", path: "/notes/{id:int}" },
      { kind: "http", method: "POST", path: "/notes/tags" },
      { kind: "http", method: "GET", path: "/health" },
      { kind: "http", method: "GET", path: "/api/orders" },
      { kind: "http", method: "POST", path: "/api/orders/{id}/pay" },
      { kind: "env", name: "Shop:Url" },
      { kind: "env", name: "ConnectionStrings:Notes" },
      { kind: "env", name: "SHOP_KEY" },
      { kind: "db-table", name: "Notes", columns: ["Id", "Title", "Tags"] },
    ]);
  });
});
