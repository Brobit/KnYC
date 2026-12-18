// EF Core (#135, aspnet-notes on SQLite). An ORM next to ASP.NET Core, like SQLAlchemy next to
// Flask: its rules place the database track's files (the entities, the DbContext, the
// migrations and what queries them), ASP.NET Core's place the rest.

import { EF_CORE_RULES } from "./shared-rules.ts";
import type { Profile } from "./types.ts";

export const efcore: Profile = {
  id: "efcore",
  label: "EF Core",
  kind: "database",
  trackRules: EF_CORE_RULES,
  // Not used: a file no rule places gets the web framework's default track.
  defaultTrack: "backend",
  buildOrder: [
    "the entities: classes with an Id and one property per column",
    "the DbContext: a DbSet per table, and OnModelCreating for what conventions don't say (lengths, keys, relations)",
    "the first migration (its .cs and .Designer.cs, written by `dotnet ef migrations add`) that creates those tables",
    "each later model change with the migration that makes it, in order, then the model snapshot",
    "the code that reads and writes through the DbContext (a store or repository behind the app's interface)",
  ],
  check: {
    hints: [
      "entities, the DbContext and migrations: a test that applies the migrations to a fresh SQLite file (the recipe below), then adds rows through the DbContext and reads them back from a new one",
      "the applied migrations: db.Database.GetAppliedMigrations() after Migrate()",
      "a store or repository: construct it with a DbContext on a fresh migrated file, call its methods, compare what they return",
      "never EnsureCreated(): it skips the migrations being checked",
    ],
    fallback: "unit-test",
    // Tested on aspnet-notes; the context's name is the project's own.
    recipe: `using Microsoft.EntityFrameworkCore;

// A DbContext on a new SQLite file with every migration applied (use the project's DbContext).
static NotesDbContext FreshDatabase()
{
    var path = Path.Combine(Path.GetTempPath(), $"knyc-{Guid.NewGuid():N}.db");
    var options = new DbContextOptionsBuilder<NotesDbContext>().UseSqlite($"Data Source={path};Pooling=False").Options;
    var db = new NotesDbContext(options);
    db.Database.Migrate();
    return db;
}`,
  },
  lessonHints: [
    "An entity is a plain class: EF maps its properties to columns, `Id` (or `<Name>Id`) is the key, and a DbSet<T> on the DbContext is the table.",
    "The DbContext is a unit of work: Add, Remove and property changes are tracked in memory, and SaveChanges() writes them in one transaction; AsNoTracking() reads without tracking.",
    "LINQ on a DbSet (Where, OrderBy, FirstOrDefault) is translated to SQL when it runs; ExecuteDelete / ExecuteUpdate change rows without loading them.",
    "`dotnet ef migrations add Name` compares the model with the snapshot and writes a migration (Up and Down, plus a .Designer.cs with its id and target model); Database.Migrate() applies the ones not applied yet.",
    "The model snapshot (…ModelSnapshot.cs) is the model as of the last migration: the next `migrations add` diffs against it.",
  ],
};
