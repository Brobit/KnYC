// What KnYC knows about a framework (VISION §6, design/02 ② and ④, #85). One file per framework in
// this folder, listed in index.ts: the scan's detection id, which files belong to which track, the
// natural build order, how its steps are checked, how to run it, and what lessons should explain.

import type { CheckStrategy } from "../schemas/learning-path.ts";

/** Where a file goes when a project is split into tracks (design/02 ④). */
export type FileTrack = "frontend" | "backend" | "database" | "deployment" | "shared" | "setup";

export interface TrackRule {
  /** Path glob relative to the package root: `*` within a name, `**` across folders. */
  glob: string;
  track: FileTrack;
}

export interface Profile {
  /** The scan's framework id (knyc-analyzer `scan.rs`): "express", "nestjs", "react"… */
  id: string;
  label: string;
  /** The track a project of this framework is mostly about. */
  /**
   * "database": an ORM (#98); its rules place the database track, the web framework places the
   * rest. "deployment": the deployment track's own profile, the same for every framework (#100).
   */
  kind: "frontend" | "backend" | "database" | "deployment" | "generic";
  /** First match wins; a file no rule matches goes to `defaultTrack`. */
  trackRules: TrackRule[];
  defaultTrack: FileTrack;
  /** Natural order to rebuild a project, given to the planner as guidance. */
  buildOrder: string[];
  check: {
    /** What a step's checks usually are, given to the planner and to the check writer. */
    hints: string[];
    /** The strategy when a step's own one isn't usable. */
    fallback: CheckStrategy;
    /** Tested code a generated check can copy (Prisma: a freshly migrated database, #98). */
    recipe?: string;
    /** Hints and recipe instead, for a project on Postgres (#116): its checks get a server. */
    postgres?: { hints: string[]; recipe: string };
  };
  /** How the project runs, for checks against a running server (#88). */
  run?: {
    /** package.json scripts to try, in order. */
    scripts: string[];
    /** Environment variable the server reads its port from. */
    portEnv?: string;
    /** Paths that answer once the server is up, tried in order. */
    readyPaths: string[];
    /** The port the server listens on when it ignores `portEnv` (Vite: 5173). Default 3000. */
    port?: number;
    /** Arguments that give the server its port, "{port}" replaced (Vite: " -- --port {port} --strictPort"). */
    portArgs?: string;
  };
  /**
   * How a package of this framework builds at each step, when its own build needs code that only
   * comes last (Vite bundles from main.tsx, which mounts everything): React type-checks (#92).
   */
  stepBuild?: string;
  /**
   * How a UI check mounts one component alone: a React or Vue module on an HTML page served by Vite
   * (default React, #92, #94), or a page of a Next.js app (`app/knyc-checks/<id>/page.tsx`, #93).
   */
  uiMount?: "react" | "vue" | "next-app" | "angular-main";
  /** Files, relative to the package, without which the app's own page is empty (Next.js: app/page.tsx). */
  entryFiles?: string[];
  /**
   * A framework with two tracks in one package (Next.js's frontend and backend, #93; Django's
   * backend and database, #130): how its other track differs. `profileForTrack` merges it over
   * the profile.
   */
  tracks?: Partial<Record<"frontend" | "backend" | "database", Partial<Omit<Profile, "id" | "tracks">>>>;
  /** Architecture notes lessons can use ("a router is mounted on a path prefix…"). */
  lessonHints: string[];
}
