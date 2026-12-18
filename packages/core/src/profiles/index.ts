// Framework profiles (VISION §6, #85). Adding a framework = one file in this folder, listed in
// PROFILES, plus its golden repo. A project no profile knows gets the generic one.

import { express } from "./express.ts";
import { fastify } from "./fastify.ts";
import { django } from "./django.ts";
import { fastapi } from "./fastapi.ts";
import { flask } from "./flask.ts";
import { goNetHttp } from "./go-net-http.ts";
import { gin } from "./gin.ts";
import { aspnetcore } from "./aspnetcore.ts";
import { efcore } from "./efcore.ts";
import { nestjs } from "./nestjs.ts";
import { nextjs } from "./nextjs.ts";
import { prisma } from "./prisma.ts";
import { drizzle } from "./drizzle.ts";
import { typeorm } from "./typeorm.ts";
import { sqlalchemy } from "./sqlalchemy.ts";
import { deployment } from "./deployment.ts";
import { react } from "./react.ts";
import { vue } from "./vue.ts";
import { angular } from "./angular.ts";
import { generic } from "./generic.ts";
import { matchesGlob } from "./glob.ts";
import type { FileTrack, Profile } from "./types.ts";

export type { FileTrack, Profile, TrackRule } from "./types.ts";
export { generic } from "./generic.ts";
export { globToRegExp, matchesGlob } from "./glob.ts";

export const PROFILES: Profile[] = [express, nestjs, fastify, fastapi, django, flask, gin, goNetHttp, aspnetcore, nextjs, react, vue, angular, prisma, typeorm, drizzle, sqlalchemy, efcore];

/** Profiles by the scan's framework id. */
export const profiles: Record<string, Profile> = Object.fromEntries(PROFILES.map((p) => [p.id, p]));

/**
 * Frontend frameworks the scan detects (knyc-analyzer `scan.rs` ids). Their profiles come in M4
 * (#92–#95); until then the overview still knows they aren't backends.
 */
const FRONTEND_IDS = new Set(["react", "nextjs", "vue", "nuxt", "angular", "svelte", "sveltekit"]);

export const isFrontendFramework = (id: string) => profiles[id]?.kind === "frontend" || FRONTEND_IDS.has(id);

/** The profile of a project, from the scan's frameworks ("express 4.21" or "express"); generic when none is known. */
export function profileFor(frameworks: string[]): Profile {
  const known = frameworks.map((f) => profiles[f.split(" ")[0]!]).filter((p): p is Profile => p !== undefined);
  // An ORM describes the database, not the project: the web framework comes first.
  return known.find((p) => p.kind !== "database") ?? known[0] ?? generic;
}

/**
 * The profile a track's path follows (#92): in a React web app with an Express API, the frontend
 * path is React's and the backend path Express's; the full project, or a track no framework has,
 * gets `profileFor`.
 */
export function profileForTrack(frameworks: string[], track: string): Profile {
  // Deployment files are the same for every framework (#100).
  if (track === "deployment") return deployment;
  const known = frameworks.map((f) => profiles[f.split(" ")[0]!]).filter((p): p is Profile => p !== undefined);
  if (track === "frontend" || track === "backend" || track === "database") {
    const own = known.find((p) => p.kind === track);
    if (own) return own;
    // One framework for two tracks (Next.js, #93; Django, #130): its other side.
    const both = known.find((p) => p.tracks?.[track]);
    if (both) return { ...both, ...both.tracks![track] };
  }
  return profileFor(frameworks);
}

/** A label for a framework id, known or not ("express" → "Express", "koa" → "Koa"). */
export const frameworkLabel = (id: string) => profiles[id]?.label ?? id.charAt(0).toUpperCase() + id.slice(1);

/** The track a file belongs to under a profile's rules (`path` relative to the package root). */
export function trackOf(profile: Profile, path: string): FileTrack {
  return profile.trackRules.find((rule) => matchesGlob(path, rule.glob))?.track ?? profile.defaultTrack;
}
