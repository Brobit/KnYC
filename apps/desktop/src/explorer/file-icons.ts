import { File, FileCode, FileCog, FileImage, FileJson, FileSymlink, FileText, Folder, FolderOpen, type LucideIcon } from "lucide-react";
import type { TreeEntry } from "@/lib/workspace-fs";

const BY_EXTENSION: Record<string, LucideIcon> = {
  json: FileJson,
  md: FileText,
  mdx: FileText,
  txt: FileText,
  png: FileImage,
  jpg: FileImage,
  jpeg: FileImage,
  gif: FileImage,
  svg: FileImage,
  webp: FileImage,
  ico: FileImage,
  yml: FileCog,
  yaml: FileCog,
  toml: FileCog,
  lock: FileCog,
  env: FileCog,
};

const CODE = ["ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "cs", "py", "rs", "java", "rb", "php", "vue", "svelte", "html", "css", "scss", "sql", "sh"];

/** Dotfiles and build files read as configuration: Node's, Python's, Go's and .NET's (#136). */
const CONFIG_NAMES =
  /^(\.gitignore|\.npmrc|\.nvmrc|\.editorconfig|\.prettierrc.*|\.eslintrc.*|dockerfile|makefile|\.env.*|go\.mod|go\.sum|go\.work|requirements.*\.txt|setup\.cfg|\.python-version|global\.json|nuget\.config|directory\.(build|packages)\.(props|targets))$/i;
/** Project files: a .csproj or a solution. */
const CONFIG_EXTENSIONS = ["csproj", "fsproj", "sln", "slnx", "props", "targets"];

export function fileIcon(entry: Pick<TreeEntry, "kind">, name: string, expanded = false): LucideIcon {
  if (entry.kind === "dir") return expanded ? FolderOpen : Folder;
  if (entry.kind === "symlink") return FileSymlink;
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (CONFIG_NAMES.test(name) || CONFIG_EXTENSIONS.includes(extension)) return FileCog;
  if (CODE.includes(extension)) return FileCode;
  return BY_EXTENSION[extension] ?? File;
}
