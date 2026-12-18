// Fixes to the provided setup (R_0) so early steps build on their own (design/08, improvement 2).
// They change only setup files such as tsconfig.json, never source code: the last step still
// reproduces the original sources exactly.

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/**
 * Since TypeScript 6, `types` defaults to [] and Node's types only arrive through another package's
 * types (Express's, say). A first step without that import (`config.ts` reading `process.env`)
 * then fails with "Cannot find name 'process'". When the project installs @types/node and its
 * tsconfig doesn't choose `types` itself, this adds `"types": ["node"]`.
 *
 * Returns the new tsconfig text, or null when nothing should change. Edits the text (comments and
 * formatting stay); a tsconfig that `extends` another is left alone, since its base may list types.
 */
export function withNodeTypes(tsconfig: string, pkg: PackageJson): string | null {
  if (!pkg.dependencies?.["@types/node"] && !pkg.devDependencies?.["@types/node"]) return null;
  if (/"extends"\s*:/.test(tsconfig) || /"types"\s*:/.test(tsconfig)) return null;
  const open = /"compilerOptions"\s*:\s*\{/.exec(tsconfig);
  if (!open) return null;

  const at = open.index + open[0].length;
  const rest = tsconfig.slice(at);
  if (/^\s*\}/.test(rest)) return `${tsconfig.slice(0, at)} "types": ["node"] ${rest.replace(/^\s*/, "")}`;
  const indent = /^\r?\n([ \t]*)/.exec(rest)?.[1] ?? "  ";
  const newline = tsconfig.includes("\r\n") ? "\r\n" : "\n";
  return `${tsconfig.slice(0, at)}${newline}${indent}"types": ["node"],${rest}`;
}

/**
 * .NET (#134): an app project (ASP.NET Core, a console app) is an executable, and doesn't compile
 * without its entry point (CS5001), which is the last thing written: it uses everything. Next to
 * such a project, a `Directory.Build.targets` builds it as a library while its entry file doesn't
 * exist, and imports the project's own `Directory.Build.targets` above it, if any. Null when
 * nothing should change: not an executable, or a `Directory.Build.targets` already in its folder.
 *
 * `entry` is the entry file's path relative to the project's folder ("Program.cs").
 */
export function dotnetEntryGuard(csproj: string, entry: string, hasOwnTargets: boolean): string | null {
  const executable = /<Project\s+Sdk\s*=\s*"Microsoft\.NET\.Sdk\.Web"/i.test(csproj) || /<OutputType>\s*(?:Win)?Exe\s*<\/OutputType>/i.test(csproj);
  if (!executable || hasOwnTargets) return null;
  const path = entry.replace(/\//g, "\\");
  return `<Project>
  <!-- KnYC: the app has no entry point until ${entry} is written; until then it builds as a library. -->
  <PropertyGroup Condition="!Exists('$(MSBuildThisFileDirectory)${path}')">
    <OutputType>Library</OutputType>
  </PropertyGroup>
  <PropertyGroup>
    <_KnycParentTargets>$([MSBuild]::GetPathOfFileAbove('Directory.Build.targets', '$(MSBuildThisFileDirectory)..'))</_KnycParentTargets>
  </PropertyGroup>
  <Import Project="$(_KnycParentTargets)" Condition="'$(_KnycParentTargets)' != ''" />
</Project>
`;
}

/** A C# file that is an entry point: top-level statements, or a `Main` method. */
export const isCsharpEntry = (file: { language: string; symbols: { name: string; kind: string }[] }) =>
  file.language === "csharp" && file.symbols.some((s) => (s.name === "Program" && s.kind === "variable") || /\.Main$/.test(s.name));
