// Stage ④ (design/02, #86): which track each source file belongs to, and the contracts between
// tracks. A file gets the profile of the framework whose package holds it (a monorepo can have a
// React `web/` and an Express `api/`); that profile's rules place it, else its default track. Only
// files no rule places in a project with both a frontend and a backend framework are left to the
// AI. When a learner picks one track, the plan, the timeline and the checks run over that track's
// units: every other file stays the original code (design/02 "Starting the learner's workspace").

import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import { generic, isFrontendFramework, matchesGlob, profiles, type FileTrack, type Profile } from "../profiles/index.ts";
import type { TrackId } from "../schemas/common.ts";
import type { Contract } from "../schemas/project.ts";
import type { Graph, Scan } from "../sys/knyc-sys.ts";
import type { Summaries } from "./summaries.ts";
import type { Units } from "./units.ts";

/** Tracks a learner can pick (besides the full project). */
export const CODE_TRACKS = ["frontend", "backend", "database", "deployment"] as const;
export type CodeTrack = (typeof CODE_TRACKS)[number];

export interface TrackContract {
  /** The track that provides it (the backend serves an endpoint, reads an env var…). */
  track: FileTrack;
  contract: Contract;
}

/** `<cache>/tracks.json` */
export interface TrackSplit {
  /** Source file → its track. */
  files: Record<string, FileTrack>;
  /** Files the profiles couldn't place; the AI classified them (or they wait for it). */
  leftovers: string[];
  contracts: TrackContract[];
}

/** A framework's profile; a frontend framework without one yet still counts as frontend. */
function profileForFramework(id: string): Profile {
  const known = profiles[id];
  if (known) return known;
  return isFrontendFramework(id) ? { ...generic, id, kind: "frontend", defaultTrack: "frontend" } : generic;
}

const inRoot = (path: string, root: string) => root === "." || root === "" || path === root || path.startsWith(`${root}/`);
const relative = (path: string, root: string) => (root === "." || root === "" ? path : path.slice(root.length + 1));

/** The tracks the profiles give each source file; files they can't place are listed as leftovers. */
export function splitByRules(scan: Scan, graph: Graph): TrackSplit {
  const frameworks = scan.frameworks.map((f) => ({ root: f.root, profile: profileForFramework(f.profileId) }));
  const kinds = new Set(frameworks.map((f) => f.profile.kind));
  const mixed = kinds.has("frontend") && kinds.has("backend");
  const files: Record<string, FileTrack> = {};
  const leftovers: string[] = [];

  for (const file of graph.files) {
    if (file.test) continue;
    // The closest package with a framework; several at the same root are tried in turn.
    const holding = frameworks.filter((f) => inRoot(file.path, f.root));
    const depth = Math.max(-1, ...holding.map((f) => (f.root === "." ? 0 : f.root.split("/").length)));
    const closest = holding.filter((f) => (f.root === "." ? 0 : f.root.split("/").length) === depth);
    const candidates = closest.length > 0 ? closest.map((f) => ({ profile: f.profile, path: relative(file.path, f.root) })) : [{ profile: generic, path: file.path }];

    // An ORM's rules first: they know its files better than the web framework's shared rules.
    const byRules = [...candidates].sort((a, b) => Number(b.profile.kind === "database") - Number(a.profile.kind === "database"));
    const ruled = byRules.map((c) => c.profile.trackRules.find((rule) => matchesGlob(c.path, rule.glob))?.track).find(Boolean);
    // An ORM's profile only places database files (#98); the web framework next to it, or the
    // generic profile, gives the default.
    const placing = candidates.filter((c) => c.profile.kind !== "database");
    const defaults = placing.length > 0 ? placing : [{ profile: generic, path: file.path }];
    if (ruled) files[file.path] = ruled;
    else if (defaults.length === 1 && (defaults[0]!.profile.kind !== "generic" || !mixed)) files[file.path] = defaults[0]!.profile.defaultTrack;
    else {
      // Two frameworks at the same root, or no framework in a full-stack project: the AI decides.
      files[file.path] = defaults[0]!.profile.defaultTrack;
      leftovers.push(file.path);
    }
  }
  // "Shared" means shared between tracks: with a single code track (an Express API alone), its
  // shared folder is part of that track and is taught with it.
  const code = new Set(Object.values(files).filter((t): t is CodeTrack => (CODE_TRACKS as readonly string[]).includes(t)));
  if (code.size <= 1 && leftovers.length === 0) {
    const only = [...code][0] ?? "backend";
    for (const [path, track] of Object.entries(files)) if (track === "shared") files[path] = only;
  }
  return { files, leftovers, contracts: [] };
}

export const leftoverAnswer = z.object({
  files: z.array(z.object({ path: z.string(), track: z.enum(["frontend", "backend", "database", "deployment", "shared", "setup"]) })),
});

export function leftoverPrompt(split: TrackSplit, summaries: Summaries): string {
  const roles = new Map(summaries.files.map((f) => [f.path, f.role]));
  const placed = Object.entries(split.files).filter(([path]) => !split.leftovers.includes(path));
  return `${summaries.project.name}: ${summaries.project.purpose}
Architecture: ${summaries.project.architecture}

# Files already placed (examples)
${placed
  .slice(0, 40)
  .map(([path, track]) => `- ${path}: ${track}`)
  .join("\n")}

# Files to place
${split.leftovers.map((path) => `- ${path}${roles.has(path) ? `: ${roles.get(path)}` : ""}`).join("\n")}

Give each file to place its track: "frontend" (UI in the browser), "backend" (server, API), "database" (schema, migrations, queries), "deployment" (containers, CI), "shared" (types or helpers several tracks use) or "setup" (configuration).
Answer as JSON: { "files": [{ "path": "...", "track": "..." }] } with every file to place.`;
}

/** Lets the AI place the leftovers (one cheap call); a file it skips keeps its default. */
export async function classifyLeftovers(client: AiClient, split: TrackSplit, summaries: Summaries): Promise<TrackSplit> {
  if (split.leftovers.length === 0) return split;
  const result = await client.generate({ role: "summaries", system: "You sort a project's files into tracks for KnYC, an app that teaches a codebase track by track.", prompt: leftoverPrompt(split, summaries), schema: leftoverAnswer });
  const files = { ...split.files };
  for (const { path, track } of result.data.files) if (path in files && split.leftovers.includes(path)) files[path] = track;
  return { ...split, files };
}

const HTTP_ROUTE = /\b(?:app|router|server|fastify|api|routes?)\s*\.\s*(get|post|put|patch|delete|options|head|all)\s*\(\s*(['"`])(\/[^'"`]*)\2/gi;
/** Python (#129): `@router.get("/x")` (FastAPI, Flask 2+), on a router whose prefix it declares. */
const PY_ROUTE = /^\s*@(\w+)\.(get|post|put|patch|delete|options|head)\(\s*(?:path\s*=\s*)?["']([^"']*)["']/gm;
/** Flask's `@bp.route("/x", methods=["POST", …])`. */
const PY_FLASK_ROUTE = /^\s*@(\w+)\.route\(\s*["']([^"']*)["'](?:[^)]*?methods\s*=\s*[[(]([^\])]*)[\])])?/gm;
const PY_ROUTER = /^(\w+)\s*=\s*(?:APIRouter|Blueprint)\(([^)]*)\)/gm;
const PY_ENV = /\bos\.(?:environ\s*\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]|environ\.get\(\s*["']([A-Z][A-Z0-9_]*)["']|getenv\(\s*["']([A-Z][A-Z0-9_]*)["'])/g;

/** Django's urls (#130): `path("books/<int:id>/", view)`, not the ones that include other urls. */
const DJANGO_PATH = /^\s*(?:re_)?path\(\s*r?["']([^"']*)["']\s*,\s*(?!\s|include\(|admin\.site\.urls)/gm;
const DJANGO_MODEL = /^class\s+(\w+)\s*\(\s*(?:\w+\.)*Model\s*[,)][^\n]*\n((?:[ \t]+[^\n]*\n|[ \t]*\n)*)/gm;
const DJANGO_FIELD = /^ {4}(\w+)\s*=\s*models\.(\w+)\(/gm;

/** The tables a Django models module defines, named and shaped as Django makes them. */
function djangoTables(path: string, code: string): { name: string; columns: string[] }[] {
  const parts = path.split("/");
  const at = parts.findIndex((p) => p === "models" || p === "models.py");
  const app = at > 0 ? parts[at - 1]!.toLowerCase() : undefined;
  if (!app) return [];
  return [...code.matchAll(DJANGO_MODEL)].map((m) => ({
    name: `${app}_${m[1]!.toLowerCase()}`,
    columns: ["id", ...[...m[2]!.matchAll(DJANGO_FIELD)].filter((f) => f[2] !== "ManyToManyField").map((f) => (/^(ForeignKey|OneToOneField)$/.test(f[2]!) ? `${f[1]}_id` : f[1]!))],
  }));
}

/** SQLAlchemy's mapped classes (#131): `__tablename__` and one `Mapped[...]` attribute or Column() per column. */
const PY_CLASS = /^class\s+(\w+)\s*\([^)]*\)\s*:[^\n]*\n((?:[ \t]+[^\n]*\n|[ \t]*\n)*)/gm;
const SA_TABLENAME = /^\s+__tablename__\s*(?::[^=\n]*)?=\s*["'](\w+)["']/m;
const SA_MAPPED = /^ {4}(\w+)\s*:\s*Mapped\[.*?\]\s*(?:=\s*([\w.]+)\(\s*(?:["'](\w+)["'])?[^\n]*)?$/gm;
const SA_COLUMN = /^ {4}(\w+)\s*=\s*(?:sa\.|db\.)?Column\(\s*(?:["'](\w+)["'])?/gm;

/** The tables a SQLAlchemy models module defines, with their columns. */
function sqlalchemyTables(code: string): { name: string; columns: string[] }[] {
  const tables: { name: string; columns: string[] }[] = [];
  for (const m of `${code}\n`.matchAll(PY_CLASS)) {
    const name = SA_TABLENAME.exec(m[2]!)?.[1];
    if (!name) continue;
    const mapped = [...m[2]!.matchAll(SA_MAPPED)].filter((c) => !c[2] || /(^|\.)mapped_column$/.test(c[2])).map((c) => c[3] ?? c[1]!);
    const columns = [...m[2]!.matchAll(SA_COLUMN)].map((c) => c[2] ?? c[1]!);
    tables.push({ name, columns: [...mapped, ...columns] });
  }
  return tables;
}

/** The routes a Python module declares, with its routers' prefixes (`APIRouter(prefix="/notes")`). */
function pythonRoutes(code: string): { method: string; path: string }[] {
  const prefixes = new Map<string, string>();
  for (const m of code.matchAll(PY_ROUTER)) prefixes.set(m[1]!, /\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(m[2]!)?.[1] ?? "");
  const full = (router: string, path: string) => `${(prefixes.get(router) ?? "").replace(/\/$/, "")}${path}` || "/";
  const routes = [...code.matchAll(PY_ROUTE)].map((m) => ({ method: m[2]!.toUpperCase(), path: full(m[1]!, m[3]!) }));
  for (const m of code.matchAll(PY_FLASK_ROUTE)) {
    const methods = m[3] ? [...m[3].matchAll(/["'](\w+)["']/g)].map((x) => x[1]!.toUpperCase()) : ["GET"];
    for (const method of methods) routes.push({ method, path: full(m[1]!, m[2]!) });
  }
  return routes;
}

/** Go's ServeMux (#133): `mux.HandleFunc("GET /notes/{id}", …)`, the method optional. */
const GO_MUX_ROUTE = /\.Handle(?:Func)?\(\s*"(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE)\s+)?[^"\s/]*(\/[^"]*)"/g;
/** Gin's `api := r.Group("/api")` and `api.GET("/products/:id", …)`. */
const GIN_GROUP = /^\s*(\w+)\s*:?=\s*(\w+)\.Group\(\s*"([^"]*)"/gm;
const GIN_ROUTE = /\b(\w+)\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any)\(\s*"([^"]*)"/g;
const GO_ENV = /\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]*)"/g;

/** The routes a Go file declares, with the prefixes of its Gin groups (nested ones too). */
function goRoutes(code: string): { method: string; path: string }[] {
  const groups = new Map<string, { parent: string; prefix: string }>();
  for (const m of code.matchAll(GIN_GROUP)) groups.set(m[1]!, { parent: m[2]!, prefix: m[3]! });
  const prefixOf = (name: string, seen = new Set<string>()): string => {
    const group = groups.get(name);
    if (!group || seen.has(name)) return "";
    seen.add(name);
    return `${prefixOf(group.parent, seen)}${group.prefix}`.replace(/\/+$/, "");
  };
  const routes = [...code.matchAll(GO_MUX_ROUTE)].map((m) => ({ method: m[1] ?? "ANY", path: m[2]! }));
  for (const m of code.matchAll(GIN_ROUTE)) routes.push({ method: m[2] === "Any" ? "ANY" : m[2]!, path: `${prefixOf(m[1]!)}${m[3]!}` || "/" });
  return routes;
}

// ASP.NET Core (#135): minimal APIs on route groups (`var notes = app.MapGroup("/notes")`,
// `notes.MapGet("/{id:int}", Get)`), and controllers (`[Route("api/[controller]")]` with
// `[HttpGet("{id}")]`).
const CS_GROUP = /\b(?:var\s+)?(\w+)\s*=\s*(\w+)\.MapGroup\(\s*"([^"]*)"/g;
const CS_MAP = /\b(\w+)\.Map(Get|Post|Put|Patch|Delete|Methods)\(\s*"([^"]*)"/g;
const CS_CONTROLLER_ROUTE = /\[Route\(\s*"([^"]*)"\s*\)\][\s\S]*?class\s+(\w+?)(?:Controller)?\b/;
const CS_ACTION = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/g;
// Configuration the code reads: Configuration["Key"], GetConnectionString("Notes"), GetSection("Notes"), environment variables.
const CS_CONFIG = /\bConfiguration\[\s*"([\w:]+)"\s*\]|\bGetConnectionString\(\s*"(\w+)"\s*\)|\bEnvironment\.GetEnvironmentVariable\(\s*"(\w+)"\s*\)/g;
const EF_TABLE = /\bCreateTable\(\s*name\s*:\s*"(\w+)"[\s\S]*?columns\s*:\s*table\s*=>\s*new\s*\{([\s\S]*?)\}\s*,\s*constraints/g;
const EF_COLUMN = /^\s*(\w+)\s*=\s*table\.Column</gm;
const EF_ADD_COLUMN = /\bAddColumn<[^>]*>\(\s*name\s*:\s*"(\w+)"\s*,\s*table\s*:\s*"(\w+)"/g;

/** The routes a C# file maps: minimal APIs with their groups' prefixes (nested ones too), and controller actions. */
function csharpRoutes(code: string): { method: string; path: string }[] {
  const groups = new Map<string, { parent: string; prefix: string }>();
  for (const m of code.matchAll(CS_GROUP)) groups.set(m[1]!, { parent: m[2]!, prefix: m[3]! });
  const prefixOf = (name: string, seen = new Set<string>()): string => {
    const group = groups.get(name);
    if (!group || seen.has(name)) return "";
    seen.add(name);
    return `${prefixOf(group.parent, seen)}/${group.prefix.replace(/^\/+|\/+$/g, "")}`.replace(/\/+$/, "");
  };
  const join = (prefix: string, path: string) => `${prefix}/${path.replace(/^\/+/, "")}`.replace(/\/+$/, "").replace(/\/{2,}/g, "/") || "/";
  const routes = [...code.matchAll(CS_MAP)].map((m) => ({ method: m[2] === "Methods" ? "ANY" : m[2]!.toUpperCase(), path: join(prefixOf(m[1]!), m[3]!) }));
  const controller = CS_CONTROLLER_ROUTE.exec(code);
  if (controller) {
    const base = `/${controller[1]!.replace("[controller]", controller[2]!.toLowerCase()).replace(/^\/+/, "")}`;
    for (const m of code.matchAll(CS_ACTION)) routes.push({ method: m[1]!.toUpperCase(), path: join(base, m[2] ?? "") });
  }
  return routes;
}

const ENV_VAR = /\bprocess\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\])|\bimport\.meta\.env\.([A-Z][A-Z0-9_]*)/g;
const PRISMA_MODEL = /^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm;
const SQL_TABLE = /create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?(\w+)["`]?\s*\(([\s\S]*?)\);/gi;

/**
 * The contracts other tracks rely on, read from the code without AI: the routes the backend
 * declares (as written in their router: a prefix mounted elsewhere isn't added), the environment
 * variables each track reads, the tables the database defines.
 */
export function extractContracts(sources: Map<string, string>, split: TrackSplit): TrackContract[] {
  const found = new Map<string, TrackContract>();
  const add = (track: FileTrack, contract: Contract) => {
    const key = `${track}:${JSON.stringify(contract)}`;
    if (!found.has(key)) found.set(key, { track, contract });
  };
  const efTables = new Map<string, string[]>();
  for (const [path, code] of sources) {
    const track = split.files[path] ?? (path.endsWith(".prisma") || path.endsWith(".sql") ? "database" : undefined);
    if (!track) continue;
    if (path.endsWith(".py")) {
      if (track === "backend") for (const route of pythonRoutes(code)) add(track, { kind: "http", ...route });
      if (track === "backend" && /(^|\/)urls\.py$/.test(path)) for (const m of code.matchAll(DJANGO_PATH)) add(track, { kind: "http", method: "ANY", path: `/${m[1]!}` });
      if (track === "database") for (const table of [...djangoTables(path, code), ...sqlalchemyTables(code)]) add(track, { kind: "db-table", ...table });
      for (const m of code.matchAll(PY_ENV)) add(track, { kind: "env", name: (m[1] ?? m[2] ?? m[3])! });
      continue;
    }
    if (path.endsWith(".cs")) {
      if (track === "backend") for (const route of csharpRoutes(code)) add(track, { kind: "http", ...route });
      if (track === "database") {
        // A table's columns over its migrations (a later one adds some), one contract per table.
        for (const m of code.matchAll(EF_TABLE)) efTables.set(m[1]!, [...(efTables.get(m[1]!) ?? []), ...[...m[2]!.matchAll(EF_COLUMN)].map((c) => c[1]!)]);
        for (const m of code.matchAll(EF_ADD_COLUMN)) efTables.set(m[2]!, [...(efTables.get(m[2]!) ?? []), m[1]!]);
      }
      for (const m of code.matchAll(CS_CONFIG)) add(track, { kind: "env", name: m[1] ?? (m[2] ? `ConnectionStrings:${m[2]}` : m[3]!) });
      continue;
    }
    if (path.endsWith(".go")) {
      if (track === "backend") for (const route of goRoutes(code)) add(track, { kind: "http", ...route });
      for (const m of code.matchAll(GO_ENV)) add(track, { kind: "env", name: m[1]! });
      continue;
    }
    if (track === "backend") for (const m of code.matchAll(HTTP_ROUTE)) add(track, { kind: "http", method: m[1]!.toUpperCase() === "ALL" ? "ANY" : m[1]!.toUpperCase(), path: m[3]! });
    for (const m of code.matchAll(ENV_VAR)) add(track, { kind: "env", name: (m[1] ?? m[2] ?? m[3])! });
    if (path.endsWith(".prisma")) {
      for (const m of code.matchAll(PRISMA_MODEL)) {
        const columns = m[2]!.split("\n").map((l) => l.trim().split(/\s+/)[0]!).filter((c) => /^\w+$/.test(c));
        add("database", { kind: "db-table", name: m[1]!, columns });
      }
    }
    if (path.endsWith(".sql")) {
      for (const m of code.matchAll(SQL_TABLE)) {
        const columns = m[2]!.split(",").map((c) => c.trim().split(/\s+/)[0]!.replace(/["`]/g, "")).filter((c) => /^\w+$/.test(c) && !/^(primary|foreign|unique|constraint|check)$/i.test(c));
        add("database", { kind: "db-table", name: m[1]!, columns });
      }
    }
  }
  for (const [name, columns] of efTables) add("database", { kind: "db-table", name, columns: [...new Set(columns)] });
  return [...found.values()];
}

/** The units a path over `track` teaches; the rest of the code stays the original. */
export function unitsForTrack(units: Units, split: TrackSplit | undefined, track: TrackId): Units {
  if (track === "full" || !split) return units;
  const keep = new Set(units.atoms.filter((a) => split.files[a.file] === track).map((a) => a.id));
  const atoms = units.atoms.filter((a) => keep.has(a.id));
  const byFile = new Map([...units.byFile].filter(([file]) => split.files[file] === track));
  // What a unit needs from another track is there from the start (the original code).
  const needs = new Map(atoms.map((a) => [a.id, new Set([...(units.needs.get(a.id) ?? [])].filter((n) => keep.has(n)))]));
  return { atoms, byId: new Map(atoms.map((a) => [a.id, a])), byFile, needs, held: heldUnits(units, keep) };
}

/**
 * The other way round (#98): another track's code that uses this track's units (an Express route
 * calling a query) can't be there before them. It stays the original code, held back until all
 * the track's units it reaches exist.
 */
function heldUnits(units: Units, track: Set<string>): Units["held"] {
  const waitsFor = new Map<string, Set<string>>();
  for (const atom of units.atoms) {
    if (track.has(atom.id)) continue;
    // The track's atoms reached through other tracks' code (a few hundred atoms: a plain search).
    const found = new Set<string>();
    const seen = new Set([atom.id]);
    const queue = [atom.id];
    while (queue.length > 0) {
      for (const need of units.needs.get(queue.pop()!) ?? []) {
        if (track.has(need)) found.add(need);
        else if (!seen.has(need)) {
          seen.add(need);
          queue.push(need);
        }
      }
    }
    if (found.size > 0) waitsFor.set(atom.id, found);
  }
  if (waitsFor.size === 0) return undefined;
  const files = new Set([...waitsFor.keys()].map((id) => units.byId.get(id)!.file));
  const byFile = new Map([...units.byFile].filter(([file]) => files.has(file)));
  const byId = new Map([...byFile.values()].flat().map((id) => [id, units.byId.get(id)!]));
  return { byId, byFile, waitsFor };
}

/** The tracks this project has code for, in the usual order. */
export function tracksWithCode(split: TrackSplit): CodeTrack[] {
  const present = new Set(Object.values(split.files));
  return CODE_TRACKS.filter((track) => present.has(track));
}
