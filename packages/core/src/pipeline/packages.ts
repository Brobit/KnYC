// Projects with several packages (#87, design/03 `frameworks[].root`): `apps/web` + `apps/api`,
// npm / yarn / pnpm workspaces. Each package installs, builds and runs its tests in its own folder;
// a workspace root installs once for all of them (and builds them all when it has a build script).

import { profiles } from "../profiles/index.ts";
import type { Scan } from "../sys/knyc-sys.ts";

/** A project's commands per package: the scan's, or project.json's (which leave out empty ones). */
export type PackageCommands = { root: string; install?: string | null; build?: string | null; test?: string | null; run?: string | null }[];

export interface PackageCommand {
  /** Package folder, relative to the project ("." for the root). */
  root: string;
  command: string;
}

/**
 * The scan's commands, ready to run: in a workspace, the root's install covers every package, and
 * its build (when it has one) builds them all, so the packages' own installs and builds go.
 * A package whose framework builds differently step by step (React: a type check, #92) builds
 * with that, and then each package builds on its own.
 */
export function packageCommands(scan: Pick<Scan, "commands" | "packages"> & { frameworks?: Scan["frameworks"] }): PackageCommands {
  const stepBuilds = new Map((scan.frameworks ?? []).flatMap((f) => (profiles[f.profileId]?.stepBuild ? [[f.root, profiles[f.profileId]!.stepBuild!] as const] : [])));
  // The script that runs the app, in the profile's order (Next.js: `dev`; `start` needs a build, #93).
  const scriptsOf = (root: string) => ((scan.packages ?? []).find((p) => p.root === root) as { scripts?: Record<string, string> } | undefined)?.scripts ?? {};
  const runScript = (root: string) => {
    for (const f of (scan.frameworks ?? []).filter((f) => f.root === root)) {
      const script = profiles[f.profileId]?.run?.scripts.find((s) => s in scriptsOf(root));
      if (script) return `npm run ${script}`;
    }
    return undefined;
  };
  const commands = scan.commands.map((c) => {
    const run = runScript(c.root) ?? c.run;
    return { ...c, run, ...(c.build && stepBuilds.has(c.root) ? { build: stepBuilds.get(c.root)! } : {}) };
  });
  const workspace = (scan.packages ?? []).some((p) => p.root === "." && (p as { workspaces?: boolean }).workspaces === true);
  const root = commands.find((c) => c.root === ".");
  if (!workspace || !root) return commands;
  const rootBuildsAll = !!root.build && stepBuilds.size === 0;
  return commands.map((c) =>
    c.root === "." ? (rootBuildsAll || !root.build ? c : { ...c, build: null }) : { ...c, install: root.install ? null : c.install, build: rootBuildsAll ? null : c.build },
  );
}

const each = (commands: PackageCommands, key: "install" | "build"): PackageCommand[] =>
  commands.flatMap((c) => (c[key] ? [{ root: c.root, command: c[key]! }] : []));

/** What installs the dependencies, package by package (root first). */
export const installs = (commands: PackageCommands) => each(commands, "install");

/** What builds the project, package by package (root first). */
export const builds = (commands: PackageCommands) => each(commands, "build");

/** The package a file belongs to: the deepest package folder that holds it. */
export function packageOf(roots: string[], path: string): string {
  return (
    roots
      .filter((root) => root === "." || path === root || path.startsWith(`${root}/`))
      .sort((a, b) => (b === "." ? -1 : b.split("/").length) - (a === "." ? -1 : a.split("/").length))[0] ?? "."
  );
}

/** `path` relative to its package folder. */
export const inPackage = (root: string, path: string) => (root === "." ? path : path.slice(root.length + 1));

/** The folder a package's dependencies install into: `.venv` for Python (#127), else `node_modules`. */
export const dependenciesDir = (command: string) =>
  /^python\b/.test(command) ? ".venv" : /^go\b/.test(command) ? "go.sum" : /^dotnet\b/.test(command) ? "obj" : "node_modules";

/** The image checks run in, in Docker mode (#91): Python's for a Python project (#127), at the
 * version its `requires-python` asks for (">=3.12" → python:3.12-slim), Go's for a Go module at
 * go.mod's version (#132: "1.26" → golang:1.26-alpine), the .NET SDK for a .NET solution (#134),
 * else Node's. */
export function dockerImageFor(toolchains: readonly { id: string; required: string }[]): string {
  // .NET (#134): the SDK of the projects' target framework ("10.0" → mcr.microsoft.com/dotnet/sdk:10.0).
  const dotnet = toolchains.find((t) => t.id === "dotnet");
  if (dotnet && !toolchains.some((t) => t.id === "node" || t.id === "python" || t.id === "go")) {
    const version = /^(\d+)\.(\d+)/.exec(dotnet.required);
    return `mcr.microsoft.com/dotnet/sdk:${version ? `${version[1]}.${version[2]}` : "10.0"}`;
  }
  const go = toolchains.find((t) => t.id === "go");
  if (go && !toolchains.some((t) => t.id === "node" || t.id === "python")) {
    const version = /^1\.(\d+)/.exec(go.required)?.[1];
    return `golang:${version && Number(version) >= 22 ? `1.${version}` : "1"}-alpine`;
  }
  const python = toolchains.find((t) => t.id === "python");
  if (!python || toolchains.some((t) => t.id === "node")) return "node:22-slim";
  const minor = /3\.(\d+)/.exec(python.required)?.[1];
  return `python:3.${minor && Number(minor) >= 10 ? minor : "12"}-slim`;
}

/** A clear message when the command's toolchain isn't installed (#127), from what the shell said;
 * null when it's another failure. Windows' `python` without Python opens the Store alias. */
export function missingToolchain(command: string, output: string): string | null {
  const program = /^\s*(\S+)/.exec(command)?.[1] ?? "";
  if (!/^[\w.-]+$/.test(program)) return null;
  // cmd: "'python' is not recognized…"; sh: "python: not found", "python: command not found".
  const notFound =
    new RegExp(`'${program}' is not recognized|\\b${program}: (command )?not found|${program}: No such file or directory`, "i").test(output) ||
    (program === "python" && /Python was not found/i.test(output));
  if (!notFound) return null;
  if (program === "python") return "Python isn't installed (or isn't in PATH). Install Python 3, or run the checks in Docker (Settings).";
  if (program === "go") return "Go isn't installed (or isn't in PATH). Install Go, or run the checks in Docker (Settings).";
  if (program === "dotnet") return "The .NET SDK isn't installed (or isn't in PATH). Install it, or run the checks in Docker (Settings).";
  if (["npm", "pnpm", "yarn", "bun", "node"].includes(program))
    return `${program} isn't installed (or isn't in PATH). Install Node.js, or run the checks in Docker (Settings).`;
  return null;
}
