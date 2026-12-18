// The language a step's code and checks are written in (#128): prompts say it, code blocks are
// fenced with it, and generated checks are written in it (pytest for Python, go test for Go,
// xUnit for C#, node:test otherwise).

export type CheckLanguage = "javascript" | "python" | "go" | "csharp";

const EXTENSIONS: Record<string, { label: string; fence: string }> = {
  py: { label: "Python", fence: "python" },
  ts: { label: "TypeScript", fence: "ts" },
  tsx: { label: "TypeScript", fence: "tsx" },
  mts: { label: "TypeScript", fence: "ts" },
  cts: { label: "TypeScript", fence: "ts" },
  js: { label: "JavaScript", fence: "js" },
  jsx: { label: "JavaScript", fence: "jsx" },
  mjs: { label: "JavaScript", fence: "js" },
  cjs: { label: "JavaScript", fence: "js" },
  vue: { label: "Vue", fence: "vue" },
  svelte: { label: "Svelte", fence: "svelte" },
  go: { label: "Go", fence: "go" },
  cs: { label: "C#", fence: "csharp" },
};

const extension = (path: string) => /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";

/** A code block's language for a file ("app/store.py" → "python"); "" when unknown. */
export const fenceOf = (path: string) => EXTENSIONS[extension(path)]?.fence ?? "";

/** The language most of these files are written in ("Python", "TypeScript"), or null. */
export function languageLabel(paths: Iterable<string>): string | null {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const label = EXTENSIONS[extension(path)]?.label;
    if (label && label !== "Vue" && label !== "Svelte") counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** The language a package's checks are written in: its scan language. */
export const checkLanguageOf = (pkg: { language?: unknown } | undefined): CheckLanguage =>
  pkg?.language === "python" || pkg?.language === "go" || pkg?.language === "csharp" ? pkg.language : "javascript";

/** How a Go package is imported (#132): the module path, then its folder in the module. */
export const goPackagePath = (module: string, dir: string) => (dir === "." || dir === "" ? module : `${module}/${dir}`);

/** A Go file's package clause ("package notes" → "notes"). */
export const goPackageName = (code: string) => /^package\s+(\w+)/m.exec(code)?.[1] ?? null;

/** How a Python module is imported, from its path in its package ("app/routes/notes.py" → "app.routes.notes"). */
export const pythonModule = (path: string) => path.replace(/\.py$/, "").replace(/\/__init__$/, "").split("/").join(".");
