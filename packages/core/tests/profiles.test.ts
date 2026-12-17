import { describe, expect, it } from "vitest";
import graphFixture from "./fixtures/graphs/express-notes.json";
import planFixture from "./fixtures/plans/express-notes.standard.json";
import summariesFixture from "./fixtures/summaries/express-notes.json";
import {
  buildUnits,
  checksPrompt,
  frameworkLabel,
  generic,
  globToRegExp,
  graphSchema,
  isFrontendFramework,
  learningPath,
  matchesGlob,
  planPrompt,
  profileFor,
  profileForTrack,
  PROFILES,
  stepContext,
  trackOf,
  type Summaries,
} from "../src/index.ts";

const express = profileFor(["express 4.21.2"]);

describe("profiles", () => {
  it("are found by the scan's framework id, with a generic one for the rest", () => {
    expect(express.id).toBe("express");
    expect(profileFor(["koa"]).id).toBe("generic");
    expect(profileFor([])).toBe(generic);
    expect(frameworkLabel("express")).toBe("Express");
    expect(frameworkLabel("koa")).toBe("Koa");
  });

  it("are complete and unique", () => {
    const ids = [...PROFILES, generic].map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const profile of [...PROFILES, generic]) {
      expect(profile.buildOrder.length).toBeGreaterThan(0);
      expect(profile.check.hints.length).toBeGreaterThan(0);
      expect(profile.trackRules.length).toBeGreaterThan(0);
      for (const rule of profile.trackRules) expect(() => globToRegExp(rule.glob)).not.toThrow();
    }
  });

  it("know which frameworks are frontends (the scan's ids)", () => {
    expect(isFrontendFramework("nextjs")).toBe(true);
    expect(isFrontendFramework("react")).toBe(true);
    expect(isFrontendFramework("express")).toBe(false);
  });
});

describe("track rules", () => {
  it("match globs within and across folders", () => {
    expect(globToRegExp("*.ts").test("a.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("src/a.ts")).toBe(false);
    expect(globToRegExp("**/*.ts").test("a.ts")).toBe(true);
    expect(globToRegExp("**/*.ts").test("src/notes/a.ts")).toBe(true);
    expect(globToRegExp("**/prisma/**").test("apps/api/prisma/schema.prisma")).toBe(true);
    expect(globToRegExp("{a,b}.json").test("b.json")).toBe(true);
    expect(globToRegExp("tsconfig*.json").test("tsconfig.build.json")).toBe(true);
    // Wildcards inside alternatives (#96: vitest.config.ts and tsconfig.build.json were "backend").
    expect(globToRegExp("{vitest.config.*,tsconfig*.json}").test("vitest.config.ts")).toBe(true);
    expect(globToRegExp("{vitest.config.*,tsconfig*.json}").test("tsconfig.build.json")).toBe(true);
    expect(globToRegExp("{a?.json,b}").test("ab.json")).toBe(true);
    expect(globToRegExp("{vitest.config.*}").test("src/vitest.config.ts")).toBe(false);
  });

  it("put an Express project's files in their tracks", () => {
    const tracks = Object.fromEntries(
      [
        "src/notes/notes.routes.ts",
        "src/app.ts",
        "package.json",
        "tsconfig.json",
        "prisma/schema.prisma",
        "db/migrations/001_init.sql",
        "Dockerfile",
        "docker-compose.yml",
        ".github/workflows/ci.yml",
        "src/types/note.ts",
        "src/notes/note.types.ts",
      ].map((path) => [path, trackOf(express, path)]),
    );
    expect(tracks).toEqual({
      "src/notes/notes.routes.ts": "backend",
      "src/app.ts": "backend",
      "package.json": "setup",
      "tsconfig.json": "setup",
      "prisma/schema.prisma": "database",
      "db/migrations/001_init.sql": "database",
      Dockerfile: "deployment",
      "docker-compose.yml": "deployment",
      ".github/workflows/ci.yml": "deployment",
      "src/types/note.ts": "shared",
      "src/notes/note.types.ts": "shared",
    });
  });

  it("give each track of a full-stack repo its framework's profile (#92)", () => {
    const frameworks = ["express 5.3.0", "react 19.3.1"];
    expect(profileForTrack(frameworks, "frontend").id).toBe("react");
    expect(profileForTrack(frameworks, "backend").id).toBe("express");
    expect(profileForTrack(frameworks, "full").id).toBe("express");
    expect(profileForTrack(["express 5.3.0"], "frontend").id).toBe("express");
    const react = profileForTrack(frameworks, "frontend");
    expect(react).toMatchObject({ kind: "frontend", run: { port: 5173, portArgs: "-- --port {port} --strictPort" }, check: { fallback: "build" } });
    expect(trackOf(react, "src/components/NoteItem.tsx")).toBe("frontend");
    expect(trackOf(react, "vite.config.ts")).toBe("setup");
  });

  it("put a Fastify project's files in their tracks (#97)", () => {
    const fastify = profileFor(["fastify 5.12.7"]);
    expect(fastify).toMatchObject({ id: "fastify", label: "Fastify", kind: "backend", run: { portEnv: "PORT", readyPaths: ["/health", "/"] } });
    expect(fastify.lessonHints.join(" ")).toContain("fastify-plugin");
    expect(Object.fromEntries(["src/plugins/store.ts", "src/links/links.routes.ts", "src/server.ts", "tsconfig.json"].map((path) => [path, trackOf(fastify, path)]))).toEqual({
      "src/plugins/store.ts": "backend",
      "src/links/links.routes.ts": "backend",
      "src/server.ts": "backend",
      "tsconfig.json": "setup",
    });
  });

  it("put a Django project's models and migrations on the database track, with its own database side (#130)", () => {
    const django = profileFor(["django 6.1.4"]);
    expect(django).toMatchObject({ id: "django", kind: "backend", run: { portEnv: "PORT", port: 8000 } });
    const paths = ["catalog/models.py", "shop/models/order.py", "catalog/migrations/0001_initial.py", "catalog/views.py", "catalog/admin.py", "library/settings.py", "manage.py", "pyproject.toml"];
    expect(Object.fromEntries(paths.map((path) => [path, trackOf(django, path)]))).toEqual({
      "catalog/models.py": "database",
      "shop/models/order.py": "database",
      "catalog/migrations/0001_initial.py": "database",
      "catalog/views.py": "backend",
      "catalog/admin.py": "backend",
      "library/settings.py": "backend",
      "manage.py": "backend",
      "pyproject.toml": "setup",
    });
    expect(profileForTrack(["django"], "backend")).toMatchObject({ id: "django", kind: "backend" });
    const database = profileForTrack(["django"], "database");
    expect(database).toMatchObject({ id: "django", kind: "database", defaultTrack: "database" });
    expect(database.check.hints.join(" ")).toContain("pytest.mark.django_db");
    expect(database.lessonHints.join(" ")).toContain("makemigrations");
    // A separate ORM still wins the database track.
    expect(profileForTrack(["express", "prisma"], "database").id).toBe("prisma");
  });

  it("put a Flask project's files in their tracks, with SQLAlchemy's on the database track (#131)", () => {
    const frameworks = ["flask 3.1.3", "sqlalchemy 2.1.10"];
    const flask = profileFor(frameworks);
    expect(flask).toMatchObject({ id: "flask", label: "Flask", kind: "backend", run: { portEnv: "PORT", port: 8000 } });
    expect(flask.check.hints.join(" ")).toContain("test_client");
    const database = profileForTrack(frameworks, "database");
    expect(database).toMatchObject({ id: "sqlalchemy", kind: "database" });
    expect(database.check.recipe).toContain('command.upgrade(config, "head")');
    expect(database.lessonHints.join(" ")).toContain("--autogenerate");
    expect(profileForTrack(frameworks, "backend").id).toBe("flask");
    const paths = ["links/models.py", "links/db.py", "alembic.ini", "alembic/env.py", "alembic/versions/0001_links.py", "app/repositories/links.py", "links/services.py", "links/session.py", "links/blueprints/api.py", "wsgi.py"];
    // The ORM's rules first, then the web framework's (as splitByRules tries them).
    const track = (path: string) => (database.trackRules.some((r) => matchesGlob(path, r.glob)) ? trackOf(database, path) : trackOf(flask, path));
    expect(Object.fromEntries(paths.map((path) => [path, track(path)]))).toEqual({
      "links/models.py": "database",
      "links/db.py": "database",
      "alembic.ini": "database",
      "alembic/env.py": "database",
      "alembic/versions/0001_links.py": "database",
      "app/repositories/links.py": "database",
      "links/services.py": "backend",
      "links/session.py": "backend",
      "links/blueprints/api.py": "backend",
      "wsgi.py": "backend",
    });
  });

  it("put a FastAPI project's files in their tracks, run on uvicorn's port (#129)", () => {
    const fastapi = profileFor(["fastapi 0.164.0"]);
    expect(fastapi).toMatchObject({ id: "fastapi", label: "FastAPI", kind: "backend", run: { portEnv: "PORT", readyPaths: ["/health", "/docs", "/"], port: 8000 } });
    expect(fastapi.lessonHints.join(" ")).toContain("Depends");
    expect(fastapi.check.hints.join(" ")).toContain("TestClient");
    const paths = ["app/main.py", "app/routes/notes.py", "app/models.py", "app/deps.py", "pyproject.toml", "requirements-dev.txt", "alembic/versions/001_init.py", "Dockerfile", ".python-version"];
    expect(Object.fromEntries(paths.map((path) => [path, trackOf(fastapi, path)]))).toEqual({
      "app/main.py": "backend",
      "app/routes/notes.py": "backend",
      "app/models.py": "backend",
      "app/deps.py": "backend",
      "pyproject.toml": "setup",
      "requirements-dev.txt": "setup",
      "alembic/versions/001_init.py": "database",
      Dockerfile: "deployment",
      ".python-version": "setup",
    });
    expect(profileForTrack(["fastapi"], "backend").id).toBe("fastapi");
  });

  it("put a NestJS project's files in their tracks (#96)", () => {
    const nest = profileFor(["nestjs 12.2.0"]);
    expect(nest).toMatchObject({ id: "nestjs", label: "NestJS", kind: "backend", run: { scripts: ["start", "start:prod"], portEnv: "PORT", readyPaths: ["/health", "/"] } });
    const tracks = Object.fromEntries(
      ["src/main.ts", "src/tasks/tasks.module.ts", "src/tasks/task.entity.ts", "src/auth/api-key.guard.ts", "nest-cli.json", "vitest.config.ts", "prisma/schema.prisma", "Dockerfile"].map((path) => [path, trackOf(nest, path)]),
    );
    expect(tracks).toEqual({
      "src/main.ts": "backend",
      "src/tasks/tasks.module.ts": "backend",
      // Plain types without an ORM: the TypeORM profile (#99) decides about entities.
      "src/tasks/task.entity.ts": "backend",
      "src/auth/api-key.guard.ts": "backend",
      "nest-cli.json": "setup",
      "vitest.config.ts": "setup",
      "prisma/schema.prisma": "database",
      Dockerfile: "deployment",
    });
  });

  it("put a Vue project's files in their tracks, checked as React's (#94)", () => {
    const vue = profileFor(["vue 3.5.45"]);
    expect(vue).toMatchObject({ id: "vue", label: "Vue", kind: "frontend", uiMount: "vue", stepBuild: "npx vue-tsc --noEmit", run: { scripts: ["dev", "start"], port: 5173 } });
    const tracks = Object.fromEntries(
      ["src/App.vue", "src/components/NoteItem.vue", "src/stores/notes.ts", "src/router.ts", "src/main.ts", "src/env.d.ts", "vite.config.ts", "index.html"].map((path) => [path, trackOf(vue, path)]),
    );
    expect(tracks).toEqual({
      "src/App.vue": "frontend",
      "src/components/NoteItem.vue": "frontend",
      "src/stores/notes.ts": "frontend",
      "src/router.ts": "frontend",
      "src/main.ts": "frontend",
      "src/env.d.ts": "setup",
      "vite.config.ts": "setup",
      "index.html": "frontend",
    });
  });

  it("check an Angular app on ng serve, its mounts as main.ts until it has one (#95)", () => {
    const angular = profileFor(["angular 22.2.6"]);
    expect(angular).toMatchObject({ id: "angular", kind: "frontend", uiMount: "angular-main", entryFiles: ["src/main.ts"], stepBuild: "npx ngc -p tsconfig.json --noEmit", run: { scripts: ["start"], port: 4200 } });
    const tracks = Object.fromEntries(["src/app/notes.service.ts", "src/app/components/note-item.component.ts", "src/main.ts", "angular.json", "src/environments/environment.ts"].map((path) => [path, trackOf(angular, path)]));
    expect(tracks).toEqual({
      "src/app/notes.service.ts": "frontend",
      "src/app/components/note-item.component.ts": "frontend",
      "src/main.ts": "frontend",
      "angular.json": "setup",
      "src/environments/environment.ts": "setup",
    });
    // A component's template calls its methods: they're part of its class, not units of their own.
    const form = { path: "src/app/note-form.component.ts", language: "typescript", loc: 20, test: false, parseErrors: false, imports: [], exports: ["NoteFormComponent", "Helper"] };
    const graph = graphSchema.parse({
      files: [
        {
          ...form,
          symbols: [
            { name: "NoteFormComponent", kind: "component", exported: true, startLine: 1, endLine: 12 },
            { name: "NoteFormComponent.submit", kind: "method", exported: false, startLine: 8, endLine: 11 },
            { name: "Helper", kind: "class", exported: true, startLine: 14, endLine: 20 },
            { name: "Helper.run", kind: "method", exported: false, startLine: 15, endLine: 19 },
          ],
        },
      ],
      edges: [],
      symbolEdges: [],
      cycles: [],
      layers: [["src/app/note-form.component.ts"]],
      external: {},
      unresolved: [],
    });
    const units = buildUnits(graph);
    expect(units.byFile.get(form.path)).toEqual([`${form.path}#NoteFormComponent`, `${form.path}#Helper`, `${form.path}#Helper.run`]);
    expect(units.byId.get(`${form.path}#NoteFormComponent`)?.kind).toBe("class");
  });

  it("split a Next.js app: pages and components the frontend, route handlers the backend (#93)", () => {
    const next = profileFor(["nextjs 16.4.6"]);
    expect(next).toMatchObject({ id: "nextjs", kind: "frontend", uiMount: "next-app" });
    expect(next.stepBuild).toMatch(/\.next\/dev\/types.*&& npx tsc --noEmit$/);
    const tracks = Object.fromEntries(
      [
        "app/page.tsx",
        "app/layout.tsx",
        "components/NoteItem.tsx",
        "hooks/useNotes.ts",
        "lib/api.ts",
        "lib/types.ts",
        "app/api/notes/route.ts",
        "app/api/notes/[id]/route.ts",
        "server/notes-store.ts",
        "middleware.ts",
        "next.config.ts",
      ].map((path) => [path, trackOf(next, path)]),
    );
    expect(tracks).toEqual({
      "app/page.tsx": "frontend",
      "app/layout.tsx": "frontend",
      "components/NoteItem.tsx": "frontend",
      "hooks/useNotes.ts": "frontend",
      "lib/api.ts": "frontend",
      "lib/types.ts": "shared",
      "app/api/notes/route.ts": "backend",
      "app/api/notes/[id]/route.ts": "backend",
      "server/notes-store.ts": "backend",
      "middleware.ts": "backend",
      "next.config.ts": "setup",
    });
    // One framework, two tracks: the backend path is checked with HTTP requests on `next dev`.
    expect(profileForTrack(["nextjs"], "frontend")).toBe(next);
    expect(profileForTrack(["nextjs"], "backend")).toMatchObject({ id: "nextjs", kind: "backend", run: { scripts: ["dev", "start"], readyPaths: ["/api/health", "/"], portArgs: "-- -p {port}" } });
  });
});

describe("what reads the profile", () => {
  const graph = graphSchema.parse(graphFixture);
  const summaries = summariesFixture as Summaries;
  const path = learningPath.parse(planFixture);

  it("the planner: build order and check hints (Express unchanged, generic phrased for any project)", () => {
    const input = { track: "backend" as const, size: "standard" as const, units: buildUnits(graph), summaries, hasTests: true };
    const forExpress = planPrompt({ ...input, profile: express });
    expect(forExpress).toContain("# Express projects\nNatural build order:\n1. configuration and shared types");
    expect(forExpress).toContain("- routes and the app: HTTP requests against the running app");
    expect(planPrompt({ ...input, profile: generic })).toContain("# Projects in general");
  });

  it("the check writer: how the framework's steps are checked", () => {
    const ctx = { step: path.steps[0]!, diff: "", importPaths: new Map(), dependencies: [], exports: new Map(), context: new Map() };
    expect(checksPrompt({ ...ctx, profile: express })).toContain("How steps of Express projects are usually checked:\n- routes and the app");
    expect(checksPrompt(ctx)).not.toContain("usually checked");
  });

  it("lessons, hints and the chat: the framework's architecture notes", () => {
    const context = stepContext({ projectName: "express-notes", path, stepId: path.steps[0]!.id, summaries, diff: "", profile: express });
    expect(context).toContain("# Express notes (use them where this step meets them)");
    expect(context).toContain("Routers group the routes of one feature");
    expect(stepContext({ projectName: "x", path, stepId: path.steps[0]!.id, summaries, diff: "", profile: generic })).not.toContain("notes (use them");
  });
});
