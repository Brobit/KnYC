// Track rules every JavaScript profile shares (#85): setup files, the database, deployment. A
// profile puts its own rules first and these after them.

import type { TrackRule } from "./types.ts";

export const SETUP_RULES: TrackRule[] = [
  { glob: "{package.json,package-lock.json,pnpm-lock.yaml,yarn.lock,pnpm-workspace.yaml}", track: "setup" },
  { glob: "{tsconfig*.json,jsconfig.json,.nvmrc,.node-version,.npmrc.example}", track: "setup" },
  { glob: "{.eslintrc*,eslint.config.*,.prettierrc*,prettier.config.*,.editorconfig,.gitignore}", track: "setup" },
  { glob: "{vitest.config.*,jest.config.*,babel.config.*,.babelrc}", track: "setup" },
];

export const DATABASE_RULES: TrackRule[] = [
  { glob: "**/prisma/**", track: "database" },
  { glob: "**/{migrations,migration,seeds,seeders}/**", track: "database" },
  { glob: "**/*.sql", track: "database" },
  { glob: "{drizzle.config.*,ormconfig.*,knexfile.*}", track: "database" },
];

export const DEPLOYMENT_RULES: TrackRule[] = [
  { glob: "**/{Dockerfile,Dockerfile.*,.dockerignore}", track: "deployment" },
  { glob: "{docker-compose*.yml,docker-compose*.yaml,compose*.yml,compose*.yaml}", track: "deployment" },
  { glob: ".github/**", track: "deployment" },
  { glob: "{.gitlab-ci.yml,Procfile,fly.toml,render.yaml,vercel.json,netlify.toml}", track: "deployment" },
];

/** Python projects' setup files (#129): packaging, the interpreter version, test and lint config. */
export const PYTHON_SETUP_RULES: TrackRule[] = [
  { glob: "{pyproject.toml,setup.py,setup.cfg,requirements*.txt,requirements/**,poetry.lock,uv.lock,Pipfile,Pipfile.lock}", track: "setup" },
  { glob: "{.python-version,pytest.ini,tox.ini,noxfile.py,ruff.toml,.ruff.toml,mypy.ini,.flake8,.gitignore,.editorconfig,.env.example}", track: "setup" },
];

/** Python's database files (#129): Alembic migrations (Django's `migrations/` is in DATABASE_RULES). */
export const PYTHON_DATABASE_RULES: TrackRule[] = [
  { glob: "alembic.ini", track: "database" },
  { glob: "**/alembic/**", track: "database" },
];

/** Go modules' setup files (#133): the module, its checksums, tool and lint config. */
export const GO_SETUP_RULES: TrackRule[] = [
  { glob: "{go.mod,go.sum,go.work,go.work.sum,tools.go}", track: "setup" },
  { glob: "{.golangci.yml,.golangci.yaml,.golangci.toml,Makefile,.gitignore,.editorconfig,.env.example}", track: "setup" },
];

/** .NET's setup files (#135): solutions and projects, shared build props, SDK and NuGet config. */
export const CSHARP_SETUP_RULES: TrackRule[] = [
  { glob: "{*.sln,*.slnx,*.csproj,Directory.Build.props,Directory.Build.targets,Directory.Packages.props,global.json,nuget.config,NuGet.config}", track: "setup" },
  { glob: "{appsettings*.json,Properties/launchSettings.json,.editorconfig,.gitignore}", track: "setup" },
];

/** EF Core's files (#135): migrations, the DbContext, entities and what works on them. */
export const EF_CORE_RULES: TrackRule[] = [
  { glob: "**/Migrations/**", track: "database" },
  { glob: "**/*DbContext.cs", track: "database" },
  { glob: "**/*DbContextFactory.cs", track: "database" },
  { glob: "**/{Data,Entities,Persistence}/**", track: "database" },
];
