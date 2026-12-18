// ASP.NET Core (#135, golden repo aspnet-notes): minimal APIs (MapGet on route groups) or
// controllers, services registered in Program.cs's container, options bound from configuration,
// an exception handler. Checked with xUnit (#134): WebApplicationFactory<Program> in-process.

import { CSHARP_SETUP_RULES, DEPLOYMENT_RULES, EF_CORE_RULES } from "./shared-rules.ts";
import type { Profile } from "./types.ts";

export const aspnetcore: Profile = {
  id: "aspnetcore",
  label: "ASP.NET Core",
  kind: "backend",
  // EF Core's files are the database track's even when the project has no EF Core profile match.
  trackRules: [...CSHARP_SETUP_RULES, ...EF_CORE_RULES, ...DEPLOYMENT_RULES],
  defaultTrack: "backend",
  buildOrder: [
    "the options classes bound from configuration (a Section name and properties with defaults)",
    "the domain: records and the exceptions the code throws",
    "storage behind an interface, then an implementation of it",
    "services with the business rules, taking what they need in their (primary) constructor",
    "the exception handler (IExceptionHandler) that turns the domain's exceptions into status codes",
    "endpoints, one feature at a time: an extension method on IEndpointRouteBuilder that maps a route group (MapGroup(\"/notes\")), or a controller",
    "Program.cs: the services registered in the container, the middleware, the endpoints, app.Run()",
  ],
  check: {
    hints: [
      "endpoints: in-process with WebApplicationFactory<Program> and its CreateClient(): status codes, Location headers, JSON bodies read with ReadFromJsonAsync",
      "settings and storage for a test: factory.WithWebHostBuilder(b => b.UseSetting(\"Section:Key\", value)), or ConfigureTestServices to replace a registration",
      "services and domain rules: unit tests that construct them directly, with a fake or in-memory store and a fixed TimeProvider",
      "errors: Assert.Throws<TheException>(() => ...) on services, 404 / 400 through the HTTP client",
    ],
    fallback: "unit-test",
  },
  // dotnet run --no-launch-profile: launchSettings.json's URLs would win over the port.
  run: { scripts: [], portEnv: "ASPNETCORE_HTTP_PORTS", readyPaths: ["/health", "/"], port: 5000 },
  lessonHints: [
    "Program.cs builds the app in two halves: builder.Services registers what the app needs (AddSingleton, AddScoped once per request, AddTransient each time), then app maps middleware and endpoints and app.Run() starts it.",
    "Dependency injection: a class asks for what it needs in its constructor (a primary constructor: `class NoteService(INoteStore store)`), and the container builds it with the registered services.",
    "Minimal APIs: app.MapGet(\"/notes/{id:int}\", handler) maps a route to a method; its parameters come from the route, the query, the JSON body or the container; Results.Ok / Results.Created / Results.NotFound answer.",
    "A route group shares a prefix: var notes = app.MapGroup(\"/notes\"); notes.MapGet(\"/\", List). An extension method on IEndpointRouteBuilder keeps a feature's endpoints together.",
    "Options: builder.Services.Configure<NotesOptions>(configuration.GetSection(\"Notes\")) binds appsettings.json's section to a class, read through IOptions<NotesOptions>.",
    "An IExceptionHandler turns exceptions into responses in one place, so endpoints only throw (NotFound → 404).",
    "WebApplicationFactory<Program> starts the whole app in memory for tests; CreateClient() sends real HTTP requests to it without a port.",
  ],
};
