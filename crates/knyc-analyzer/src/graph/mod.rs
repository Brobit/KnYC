//! Stage ③: code graph (design/02-analysis-pipeline.md ③). Files, imports, exports, symbols,
//! file and symbol dependencies, cycles, and layers from leaves to entry points.
//! TypeScript and JavaScript for now; other languages come with their profiles.

mod csharp;
mod deploy;
mod go;
pub mod parse;
mod python;
mod schema;

use crate::walk::{Walk, walk};
use parse::{Lang, ParsedFile, Symbol};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Graph {
    pub files: Vec<FileNode>,
    /// File → file dependencies (local imports only).
    pub edges: Vec<Edge>,
    /// Symbol → symbol dependencies, as unit ids ("src/a.ts#Foo" → "src/b.ts#Bar").
    pub symbol_edges: Vec<(String, String)>,
    /// Groups of files that import each other. Each group is taught together.
    pub cycles: Vec<Vec<String>>,
    /// Non-test files from leaves (layer 0, no local dependencies) to entry points.
    pub layers: Vec<Vec<String>>,
    /// External package → files importing it.
    pub external: BTreeMap<String, Vec<String>>,
    /// Relative imports that point to no file (generated code, path aliases…).
    pub unresolved: Vec<Unresolved>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileNode {
    pub path: String,
    pub language: &'static str,
    pub loc: usize,
    pub test: bool,
    pub parse_errors: bool,
    pub imports: Vec<FileImport>,
    pub exports: Vec<String>,
    pub symbols: Vec<Symbol>,
    /// Members the file adds to other types (module augmentation).
    #[serde(skip)]
    pub augments: BTreeSet<String>,
    /// Database tables, lower-cased (#98, #99): table → the model that defines it (a Prisma model,
    /// a Drizzle table, a TypeORM entity), or → "" for the tables a migration touches.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub tables: BTreeMap<String, String>,
    /// Go (#132): the package clause's name; files of a folder with the same one see each other.
    #[serde(skip)]
    pub package: Option<String>,
    /// Go (#132): method names the file's interfaces declare.
    #[serde(skip)]
    pub interface_methods: BTreeSet<String>,
    /// C# (#134): the file's namespace; `using`s of the project's namespaces that no file declares
    /// yet are removed from a step's code.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub namespace: Option<String>,
    /// C# (#134): every `using` of the file (its imports are only the libraries' namespaces).
    #[serde(skip)]
    pub usings: Vec<parse::Import>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileImport {
    pub specifier: String,
    /// Local file this import points to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved: Option<String>,
    /// Package name for non-relative imports ("express", "@nestjs/core", "node:fs").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package: Option<String>,
    pub names: Vec<String>,
    pub type_only: bool,
    pub reexport: bool,
    /// Python (#126): binds the module itself; its uses are attributes (`store.service`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub module: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub type_only: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unresolved {
    pub file: String,
    pub specifier: String,
}

pub fn is_test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    path.split('/')
        .any(|dir| matches!(dir, "test" | "tests" | "__tests__" | "e2e"))
        || name.contains(".test.")
        || name.contains(".spec.")
        // pytest (#126)
        || (name.ends_with(".py")
            && (name.starts_with("test_") || name.ends_with("_test.py") || name == "conftest.py"))
        // go test (#132)
        || name.ends_with("_test.go")
        // C# test projects and classes (#134): Notes.Api.Tests/…, NoteServiceTests.cs
        || (name.ends_with(".cs")
            && (path.split('/').any(|dir| {
                [".Tests", ".Test", ".UnitTests", ".IntegrationTests", ".Specs"]
                    .iter()
                    .any(|suffix| dir.ends_with(suffix))
            }) || name.ends_with("Tests.cs")
                || name.ends_with("Test.cs")))
}

pub fn build(root: &Path) -> anyhow::Result<Graph> {
    from_walk(&walk(root)?)
}

pub fn from_walk(walked: &Walk) -> anyhow::Result<Graph> {
    let known: BTreeSet<&str> = walked.files.iter().map(|f| f.path.as_str()).collect();
    let py_roots = python::roots(&known);
    let py_tops = python::local_tops(&known, &py_roots);
    // Go modules (#132): go.mod's folder → its module path.
    let go_modules: Vec<(String, String)> = walked
        .files
        .iter()
        .filter(|f| f.path == "go.mod" || f.path.ends_with("/go.mod"))
        .filter_map(|f| {
            let module = crate::gomod::parse_go_mod(&std::fs::read_to_string(&f.abs).ok()?).module;
            let dir = f.path.rsplit_once('/').map_or("", |(d, _)| d).to_string();
            (!module.is_empty()).then_some((dir, module))
        })
        .collect();

    let mut files = Vec::new();
    let mut csharp_bases: HashMap<String, BTreeMap<String, Vec<String>>> = HashMap::new();
    // EF Core (#135): each DbContext file's DbSet<Entity> Table.
    let mut db_sets: Vec<(String, Vec<(String, String)>)> = Vec::new();
    for file in walked.ai_files() {
        let Some(lang) = Lang::from_path(&file.path) else {
            continue;
        };
        if file.path.ends_with(".d.ts") {
            continue;
        }
        let source = std::fs::read_to_string(&file.abs)?;
        let ParsedFile {
            imports,
            exports,
            symbols,
            has_errors,
            augments,
            tables,
            package,
            interface_methods,
            bases,
        } = parse::parse(lang, &source)?;
        // A Vue component is one unit named after its file, as other files import it (#94).
        let (exports, symbols) = if lang == Lang::Vue {
            let name = file
                .path
                .rsplit('/')
                .next()
                .unwrap_or(&file.path)
                .trim_end_matches(".vue")
                .to_string();
            let symbol = parse::Symbol {
                name: name.clone(),
                kind: parse::SymbolKind::Variable,
                exported: true,
                start_line: 1,
                end_line: file.lines.max(1),
                uses: Default::default(),
                members: Default::default(),
                outer_members: Default::default(),
            };
            (vec![name], vec![symbol])
        } else {
            (exports, symbols)
        };
        let tables = match lang {
            Lang::TypeScript | Lang::Tsx | Lang::JavaScript => {
                schema::ts_tables(&source, &file.path)
            }
            Lang::Python => {
                let django = schema::django_tables(&source, &file.path);
                if django.is_empty() {
                    schema::sqlalchemy_tables(&source, &file.path)
                } else {
                    django
                }
            }
            // EF Core (#135): migrations, and entities with [Table]; a DbContext's DbSets below.
            Lang::CSharp => {
                let sets = schema::ef_db_sets(&source);
                if !sets.is_empty() {
                    db_sets.push((file.path.clone(), sets));
                }
                schema::csharp_tables(&source)
            }
            _ => tables,
        };
        // C# (#134): the libraries' namespaces are found once every file's namespace is known.
        let usings = if lang == Lang::CSharp {
            imports.clone()
        } else {
            Vec::new()
        };
        let imports = if lang == Lang::CSharp {
            Vec::new()
        } else if lang == Lang::Python {
            python_imports(&file.path, imports, &known, &py_roots, &py_tops)
        } else if lang == Lang::Go {
            go_imports(imports, &known, &go_modules)
        } else {
            imports
                .into_iter()
                .map(|i| {
                    let (resolved, package) =
                        if i.specifier.starts_with('.') || i.specifier.starts_with('/') {
                            (resolve(&file.path, &i.specifier, &known), None)
                        } else {
                            (None, Some(package_name(&i.specifier)))
                        };
                    FileImport {
                        specifier: i.specifier,
                        resolved,
                        package,
                        names: i.names,
                        type_only: i.type_only,
                        reexport: i.reexport,
                        module: false,
                    }
                })
                .collect()
        };
        files.push(FileNode {
            path: file.path.clone(),
            language: lang.id(),
            loc: file.lines,
            test: is_test_file(&file.path),
            parse_errors: has_errors,
            imports,
            exports,
            symbols,
            augments,
            tables,
            namespace: if lang == Lang::CSharp {
                package.clone()
            } else {
                None
            },
            package,
            interface_methods,
            usings,
        });
        if lang == Lang::CSharp {
            csharp_bases.insert(file.path.clone(), bases);
        }
    }
    csharp_files(&mut files, &csharp_bases);
    let contexts = ef_entities(&mut files, &db_sets);

    let mut symbol_edges = symbol_edges(&files);
    let (database_files, database_symbols) = database_edges(&files, &symbol_edges, &contexts);
    symbol_edges.extend(database_symbols);
    symbol_edges.sort();
    symbol_edges.dedup();
    let mut edges: BTreeSet<Edge> = database_files.into_iter().collect();
    // Go (#132): a file that uses a declaration of another file of its package depends on it,
    // though it doesn't import it.
    let language: HashMap<&str, &str> = files
        .iter()
        .map(|f| (f.path.as_str(), f.language))
        .collect();
    for (from, to) in &symbol_edges {
        let (from, to) = (
            from.split('#').next().unwrap_or(from),
            to.split('#').next().unwrap_or(to),
        );
        let same_language = language.get(from) == language.get(to);
        let linked = matches!(language.get(from), Some(&"go" | &"csharp"));
        if from != to && same_language && linked {
            edges.insert(Edge {
                from: from.to_string(),
                to: to.to_string(),
                type_only: false,
            });
        }
    }
    let mut external: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut unresolved = Vec::new();
    for file in &files {
        for import in &file.imports {
            match (&import.resolved, &import.package) {
                (Some(to), _) if to != &file.path => {
                    edges.insert(Edge {
                        from: file.path.clone(),
                        to: to.clone(),
                        type_only: import.type_only,
                    });
                }
                (None, Some(package)) => {
                    external
                        .entry(package.clone())
                        .or_default()
                        .insert(file.path.clone());
                }
                (None, None) => unresolved.push(Unresolved {
                    file: file.path.clone(),
                    specifier: import.specifier.clone(),
                }),
                _ => {}
            }
        }
    }
    // The same file imported twice (value + type) is one dependency; keep the value one.
    let mut edges: Vec<Edge> = edges.into_iter().collect();
    edges.dedup_by(|b, a| {
        if a.from == b.from && a.to == b.to {
            a.type_only &= b.type_only;
            true
        } else {
            false
        }
    });

    let (cycles, layers) = layers(&files, &edges);

    Ok(Graph {
        files,
        edges,
        symbol_edges,
        cycles,
        layers,
        external: external
            .into_iter()
            .map(|(k, v)| (k, v.into_iter().collect()))
            .collect(),
        unresolved,
    })
}

/// Python imports resolved to files (#126). `from pkg import mod` imports the module `pkg.mod`
/// when there's one (a binding of the module), else names from `pkg`. An import of the project's
/// own package that doesn't resolve is reported; others are libraries (the standard one too).
fn python_imports(
    from: &str,
    imports: Vec<parse::Import>,
    known: &BTreeSet<&str>,
    roots: &[String],
    tops: &BTreeSet<String>,
) -> Vec<FileImport> {
    let resolve = |spec: &str| python::resolve(from, spec, known, roots);
    let make = |specifier: String, names: Vec<String>, module: bool| {
        let resolved = resolve(&specifier);
        let top = specifier.split('.').next().unwrap_or_default();
        let local = specifier.starts_with('.') || tops.contains(top);
        FileImport {
            package: (resolved.is_none() && !local).then(|| top.to_string()),
            resolved,
            specifier,
            names,
            type_only: false,
            reexport: false,
            module,
        }
    };
    let mut out = Vec::new();
    for import in imports {
        if import.module {
            out.push(make(import.specifier, import.names, true));
            continue;
        }
        let mut rest = Vec::new();
        for name in import.names {
            let sub = if import.specifier.ends_with('.') {
                format!("{}{name}", import.specifier)
            } else {
                format!("{}.{name}", import.specifier)
            };
            if name != "*" && resolve(&sub).is_some() {
                out.push(make(sub, vec![name], true));
            } else {
                rest.push(name);
            }
        }
        if !rest.is_empty() {
            out.push(make(import.specifier, rest, false));
        }
    }
    out
}

/// Go imports (#132): a path inside one of the project's modules is the package in that folder,
/// so the import points to each of its files (not its tests); other paths are libraries, the
/// standard one too ("net/http", "github.com/gin-gonic/gin").
fn go_imports(
    imports: Vec<parse::Import>,
    known: &BTreeSet<&str>,
    modules: &[(String, String)],
) -> Vec<FileImport> {
    let mut out = Vec::new();
    for import in imports {
        let path = import.specifier.as_str();
        let folder = modules.iter().find_map(|(dir, module)| {
            let rest = if path == module {
                ""
            } else {
                path.strip_prefix(module.as_str())?.strip_prefix('/')?
            };
            Some(match (dir.as_str(), rest) {
                ("", rest) => rest.to_string(),
                (dir, "") => dir.to_string(),
                (dir, rest) => format!("{dir}/{rest}"),
            })
        });
        let make = |resolved: Option<String>, package: Option<String>| FileImport {
            specifier: import.specifier.clone(),
            resolved,
            package,
            names: import.names.clone(),
            type_only: false,
            reexport: false,
            module: true,
        };
        let Some(folder) = folder else {
            out.push(make(None, Some(import.specifier.clone())));
            continue;
        };
        let in_folder: Vec<&str> = known
            .iter()
            .copied()
            .filter(|p| {
                let dir = p.rsplit_once('/').map_or("", |(d, _)| d);
                dir == folder && p.ends_with(".go") && !p.ends_with("_test.go")
            })
            .collect();
        if in_folder.is_empty() {
            out.push(make(None, None));
        }
        for file in in_folder {
            out.push(make(Some(file.to_string()), None));
        }
    }
    out
}

/// "@scope/pkg/sub" → "@scope/pkg", "express/router" → "express", "node:fs" → "node:fs".
fn package_name(specifier: &str) -> String {
    let mut parts = specifier.split('/');
    let first = parts.next().unwrap_or_default();
    if first.starts_with('@')
        && let Some(second) = parts.next()
    {
        return format!("{first}/{second}");
    }
    first.to_string()
}

fn normalize(path: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            p => out.push(p),
        }
    }
    out.join("/")
}

/// Resolves a relative import like Node/TypeScript do: "./x.js" may be "./x.ts" in the source,
/// extensions are optional, and a folder means its index file.
fn resolve(from: &str, specifier: &str, known: &BTreeSet<&str>) -> Option<String> {
    let dir = from.rsplit_once('/').map_or("", |(d, _)| d);
    let base = normalize(&format!("{dir}/{specifier}"));
    const EXTS: &[&str] = &["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];

    let mut candidates = Vec::new();
    if let Some((stem, ext)) = base.rsplit_once('.') {
        let ts_twin = match ext {
            "js" => Some(["ts", "tsx"].as_slice()),
            "jsx" => Some(["tsx"].as_slice()),
            "mjs" => Some(["mts"].as_slice()),
            "cjs" => Some(["cts"].as_slice()),
            _ => None,
        };
        if let Some(twins) = ts_twin {
            candidates.extend(twins.iter().map(|t| format!("{stem}.{t}")));
        }
    }
    candidates.push(base.clone());
    candidates.extend(EXTS.iter().map(|e| format!("{base}.{e}")));
    candidates.extend(EXTS.iter().map(|e| format!("{base}/index.{e}")));
    candidates.into_iter().find(|c| known.contains(c.as_str()))
}

fn symbol_edges(files: &[FileNode]) -> Vec<(String, String)> {
    let by_path: HashMap<&str, &FileNode> = files.iter().map(|f| (f.path.as_str(), f)).collect();
    let mut edges = BTreeSet::new();
    let csharp_globals: BTreeSet<&str> = files
        .iter()
        .flat_map(|f| f.usings.iter())
        .filter(|u| u.names == ["global"])
        .map(|u| u.specifier.as_str())
        .collect();
    for file in files {
        // Local name → (file, symbol) it refers to.
        let mut scope: HashMap<&str, (&str, &str)> = HashMap::new();
        // Python (#126): local name → the module file it binds; Go (#132): the package's files.
        let mut modules: HashMap<&str, Vec<&FileNode>> = HashMap::new();
        for import in &file.imports {
            let Some(target) = import.resolved.as_deref().and_then(|p| by_path.get(p)) else {
                continue;
            };
            if import.module {
                for name in &import.names {
                    modules.entry(name).or_default().push(target);
                }
                continue;
            }
            for name in &import.names {
                if let Some(sym) = target.symbols.iter().find(|s| &s.name == name) {
                    scope.insert(name, (target.path.as_str(), sym.name.as_str()));
                }
            }
        }
        // Go (#132): the other files of the package (a test file sees the code, not the reverse).
        for other in files
            .iter()
            .filter(|o| same_package(file, o) && (!o.test || file.test))
        {
            for sym in other.symbols.iter().filter(|s| !s.name.contains('.')) {
                scope.insert(&sym.name, (other.path.as_str(), sym.name.as_str()));
            }
        }
        // C# (#134): the types of the namespaces it sees, aliases (`using Store = …;`) and
        // the types of a `using static` class.
        if file.language == "csharp" {
            let visible = csharp_visible(file, &csharp_globals);
            for other in files.iter().filter(|o| {
                o.language == "csharp"
                    && o.path != file.path
                    && (!o.test || file.test)
                    && visible.contains(o.namespace.as_deref().unwrap_or(""))
            }) {
                for sym in other.symbols.iter().filter(|s| !s.name.contains('.')) {
                    scope.insert(&sym.name, (other.path.as_str(), sym.name.as_str()));
                }
            }
            for using in file.usings.iter().filter(|u| !u.names.is_empty()) {
                let Some((ns, ty)) = using.specifier.rsplit_once('.') else {
                    continue;
                };
                let Some(home) = files.iter().find(|o| {
                    o.namespace.as_deref() == Some(ns) && o.symbols.iter().any(|s| s.name == ty)
                }) else {
                    continue;
                };
                let name = match using.names[0].as_str() {
                    "static" | "global" => ty,
                    alias => alias,
                };
                if let Some(sym) = home.symbols.iter().find(|s| s.name == ty) {
                    scope.insert(name, (home.path.as_str(), sym.name.as_str()));
                }
            }
        }
        for sym in file.symbols.iter().filter(|s| !s.name.contains('.')) {
            scope.insert(&sym.name, (file.path.as_str(), sym.name.as_str()));
        }
        let is_class = |path: &str, name: &str| {
            by_path.get(path).is_some_and(|f| {
                f.symbols.iter().any(|s| {
                    s.name == name
                        && matches!(
                            s.kind,
                            parse::SymbolKind::Class | parse::SymbolKind::Component
                        )
                })
            })
        };
        for sym in &file.symbols {
            let from = format!("{}#{}", file.path, sym.name);
            let owner = sym.name.split('.').next().unwrap_or(&sym.name);
            // Go (#132): a method called on a value (`cfg.Addr()`, `store.Create(…)`) whose type
            // isn't named here: the methods of that name in this package and the ones it uses.
            if file.language == "go" {
                let used: Vec<&FileNode> = sym
                    .uses
                    .iter()
                    .filter_map(|u| modules.get(u.as_str()))
                    .flatten()
                    .copied()
                    .collect();
                let pool = files.iter().filter(|o| {
                    o.path == file.path
                        || (same_package(file, o) && (!o.test || file.test))
                        || used.iter().any(|u| u.path == o.path)
                });
                for other in pool {
                    for method in other.symbols.iter().filter(|m| {
                        m.kind == parse::SymbolKind::Method
                            && m.name != sym.name
                            && m.name
                                .split_once('.')
                                .is_some_and(|(_, name)| sym.members.contains(name))
                    }) {
                        edges.insert((from.clone(), format!("{}#{}", other.path, method.name)));
                    }
                }
            }
            // `store.service`: the module's symbols named like the attributes used.
            let targets = sym
                .uses
                .iter()
                .filter_map(|u| modules.get(u.as_str()))
                .flatten();
            for target in targets {
                for member in &sym.members {
                    if target.symbols.iter().any(|t| &t.name == member) {
                        edges.insert((from.clone(), format!("{}#{member}", target.path)));
                    }
                }
            }
            for used in &sym.uses {
                if let Some((path, target)) = scope.get(used.as_str())
                    && !(*path == file.path && (*target == sym.name || *target == owner))
                {
                    edges.insert((from.clone(), format!("{path}#{target}")));
                }
            }

            // Method calls: `this.products.reserveStock()` → ProductsService.reserveStock.
            // Candidate classes: those this symbol uses, those its class uses (constructor
            // parameter types), and its own class.
            let owner_sym = file.symbols.iter().find(|s| s.name == owner);
            let mut classes: BTreeSet<(&str, &str)> = sym
                .uses
                .iter()
                .chain(owner_sym.into_iter().flat_map(|o| o.uses.iter()))
                .filter_map(|name| scope.get(name.as_str()).copied())
                .filter(|(path, name)| is_class(path, name))
                .collect();
            if sym.name.contains('.') {
                classes.insert((file.path.as_str(), owner));
            }
            for member in &sym.members {
                for (path, class) in &classes {
                    let method = format!("{class}.{member}");
                    if let Some(home) = method_home(files, &by_path, path, &method)
                        && !(home == file.path && method == sym.name)
                    {
                        edges.insert((from.clone(), format!("{home}#{method}")));
                    }
                }
            }
        }
    }
    // C# (#134): an extension method is called as a member of what it extends
    // (`app.MapNotes()`), without its class's name.
    for file in files.iter().filter(|f| f.language == "csharp") {
        for sym in &file.symbols {
            let from = format!("{}#{}", file.path, sym.name);
            for other in files.iter().filter(|o| {
                o.language == "csharp" && !o.augments.is_empty() && (!o.test || file.test)
            }) {
                for extension in &other.augments {
                    let name = extension.rsplit('.').next().unwrap_or(extension);
                    if sym.members.contains(name) && *extension != sym.name {
                        edges.insert((from.clone(), format!("{}#{extension}", other.path)));
                    }
                }
            }
        }
    }
    // Module augmentation: `app.links` exists because a plugin's `declare module "fastify"` adds
    // it and the plugin decorates the app with it, so what uses the member needs that file's code
    // (its exported functions, classes and values). A file that imports it is already ordered
    // after it, and `this.links` is the class's own field.
    for file in files {
        let imported: BTreeSet<&str> = file
            .imports
            .iter()
            .filter_map(|i| i.resolved.as_deref())
            .collect();
        for sym in &file.symbols {
            for other in files
                .iter()
                .filter(|o| o.path != file.path && !o.test && !imported.contains(o.path.as_str()))
            {
                if !sym.outer_members.iter().any(|m| other.augments.contains(m)) {
                    continue;
                }
                let from = format!("{}#{}", file.path, sym.name);
                for target in other.symbols.iter().filter(|t| {
                    t.exported
                        && !t.name.contains('.')
                        && matches!(
                            t.kind,
                            parse::SymbolKind::Function
                                | parse::SymbolKind::Class
                                | parse::SymbolKind::Component
                                | parse::SymbolKind::Variable
                        )
                }) {
                    edges.insert((from.clone(), format!("{}#{}", other.path, target.name)));
                }
            }
        }
    }
    // Go (#132): code that uses a type may hand it on as an interface, which only compiles once
    // the type has the interface's methods. So using a type needs its methods named like the
    // project's interfaces' methods, and the standard library's usual ones.
    const STANDARD: [&str; 12] = [
        "ServeHTTP",
        "Error",
        "String",
        "MarshalJSON",
        "UnmarshalJSON",
        "Read",
        "Write",
        "Close",
        "Len",
        "Less",
        "Swap",
        "Unwrap",
    ];
    let mut wanted: BTreeSet<&str> = STANDARD.into_iter().collect();
    for file in files.iter().filter(|f| f.language == "go") {
        wanted.extend(file.interface_methods.iter().map(String::as_str));
    }
    let mut added = Vec::new();
    for (from, to) in &edges {
        let (Some((to_path, class)), Some((_, from_name))) =
            (to.split_once('#'), from.split_once('#'))
        else {
            continue;
        };
        let Some(target) = by_path.get(to_path).filter(|f| f.language == "go") else {
            continue;
        };
        if from_name.split('.').next() == Some(class)
            || !target
                .symbols
                .iter()
                .any(|s| s.name == class && s.kind == parse::SymbolKind::Class)
        {
            continue;
        }
        for method in &wanted {
            let method = format!("{class}.{method}");
            if let Some(home) = method_home(files, &by_path, to_path, &method) {
                added.push((from.clone(), format!("{home}#{method}")));
            }
        }
    }
    edges.extend(added);
    edges.into_iter().collect()
}

/// C# (#134), once every file is parsed: a `using` of a namespace no file declares is a library's
/// (an import of that package); a class's methods that implement its interfaces' members stay in
/// its unit (kind Field), since the class doesn't compile without them.
fn csharp_files(files: &mut [FileNode], bases: &HashMap<String, BTreeMap<String, Vec<String>>>) {
    let namespaces: BTreeSet<String> = files.iter().filter_map(|f| f.namespace.clone()).collect();
    let local = |ns: &str| {
        namespaces
            .iter()
            .any(|n| n == ns || n.starts_with(&format!("{ns}.")))
    };
    let mut interfaces: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for file in files.iter().filter(|f| f.language == "csharp") {
        for entry in &file.interface_methods {
            if let Some((iface, member)) = entry.split_once('.') {
                interfaces
                    .entry(iface.to_string())
                    .or_default()
                    .insert(member.to_string());
            }
        }
    }
    for file in files.iter_mut().filter(|f| f.language == "csharp") {
        file.imports = file
            .usings
            .iter()
            .filter(|u| {
                // An alias or a static using names a type: its namespace is what's before it.
                let ns = if u.names.is_empty() || u.names == ["global"] {
                    u.specifier.as_str()
                } else {
                    u.specifier.rsplit_once('.').map_or("", |(ns, _)| ns)
                };
                !local(ns)
            })
            .map(|u| FileImport {
                specifier: u.specifier.clone(),
                resolved: None,
                package: Some(u.specifier.clone()),
                names: u.names.clone(),
                type_only: false,
                reexport: false,
                module: false,
            })
            .collect();
        let Some(classes) = bases.get(&file.path) else {
            continue;
        };
        for (class, listed) in classes {
            let needed = csharp::required_members(listed, &interfaces);
            for symbol in file.symbols.iter_mut().filter(|s| {
                s.kind == parse::SymbolKind::Method
                    && s.name.split_once('.').is_some_and(|(owner, name)| {
                        owner == class
                            && name != "constructor"
                            && needed.as_ref().map_or(s.exported, |n| n.contains(name))
                    })
            }) {
                symbol.kind = parse::SymbolKind::Field;
            }
        }
        // What stays in a type's unit (its own code, its constructors, the members it must have)
        // can't call a method that comes later: those methods stay too, and what they call.
        let owners: BTreeSet<String> = file
            .symbols
            .iter()
            .filter(|s| !s.name.contains('.'))
            .map(|s| s.name.clone())
            .collect();
        loop {
            let staying: BTreeSet<(String, String)> = file
                .symbols
                .iter()
                .filter(|s| {
                    !s.name.contains('.')
                        || s.kind == parse::SymbolKind::Field
                        || s.name.ends_with(".constructor")
                })
                .flat_map(|s| {
                    let owner = s.name.split('.').next().unwrap_or(&s.name).to_string();
                    s.members.iter().map(move |m| (owner.clone(), m.clone()))
                })
                .collect();
            let mut changed = false;
            for symbol in file.symbols.iter_mut().filter(|s| {
                s.kind == parse::SymbolKind::Method && !s.name.ends_with(".constructor")
            }) {
                let Some((owner, name)) = symbol.name.split_once('.') else {
                    continue;
                };
                if owners.contains(owner)
                    && staying.contains(&(owner.to_string(), name.to_string()))
                {
                    symbol.kind = parse::SymbolKind::Field;
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }
    }
}

/// The namespaces a C# file sees (#134): its own and the ones around it, its `using`s, and the
/// project's `global using`s.
fn csharp_visible<'a>(file: &'a FileNode, globals: &BTreeSet<&'a str>) -> BTreeSet<&'a str> {
    let mut visible: BTreeSet<&str> = globals.clone();
    if let Some(ns) = file.namespace.as_deref() {
        let mut current = ns;
        visible.insert(current);
        while let Some((outer, _)) = current.rsplit_once('.') {
            visible.insert(outer);
            current = outer;
        }
    } else {
        visible.insert("");
    }
    for using in file.usings.iter().filter(|u| u.names.is_empty()) {
        visible.insert(using.specifier.as_str());
    }
    visible
}

/// Two Go files of the same package (#132): same folder, same package clause.
fn same_package(a: &FileNode, b: &FileNode) -> bool {
    let dir = |p: &str| p.rsplit_once('/').map_or("", |(d, _)| d).to_string();
    a.path != b.path
        && a.language == "go"
        && b.language == "go"
        && a.package.is_some()
        && a.package == b.package
        && dir(&a.path) == dir(&b.path)
}

/// The file that declares `Class.method`: the class's own file, or in Go (#132) any file of its
/// package (a method can be declared next to its type or elsewhere in the folder).
fn method_home<'a>(
    files: &'a [FileNode],
    by_path: &HashMap<&str, &'a FileNode>,
    class_path: &str,
    method: &str,
) -> Option<&'a str> {
    let declares = |f: &FileNode| {
        f.symbols
            .iter()
            .any(|s| s.name == method && s.kind == parse::SymbolKind::Method)
    };
    let own = by_path.get(class_path)?;
    if declares(own) {
        return Some(own.path.as_str());
    }
    files
        .iter()
        .find(|f| !f.test && same_package(own, f) && declares(f))
        .map(|f| f.path.as_str())
}

/// Databases (#98, #99): a migration needs the models of the tables it touches and the migration
/// before it; code that uses a model needs the first migration that touches its table, since it
/// runs against that table. Models are Prisma models, Drizzle tables and TypeORM entities; a
/// Prisma model is used through the client's accessor (`db.book.findMany`), the others through
/// imports (already symbol edges). Returns file edges (for layers) and symbol edges (unit ids).
/// EF Core (#135): a DbContext's `DbSet<T> Name` maps entity T, in its own file, to a table.
/// Returns the DbContext files: they hold the schema, and don't query it.
fn ef_entities(
    files: &mut [FileNode],
    db_sets: &[(String, Vec<(String, String)>)],
) -> BTreeSet<String> {
    let mut contexts = BTreeSet::new();
    for (context, sets) in db_sets {
        contexts.insert(context.clone());
        for (entity, table) in sets {
            let declaring = files.iter_mut().find(|f| {
                f.language == "csharp"
                    && !f.test
                    && f.symbols
                        .iter()
                        .any(|s| s.name == *entity && s.kind == parse::SymbolKind::Class)
            });
            if let Some(file) = declaring {
                file.tables
                    .entry(table.clone())
                    .or_insert_with(|| entity.clone());
            }
        }
    }
    contexts
}

/// An EF Core migration's designer file (`20261218_Initial.Designer.cs`): the other half of the
/// migration's partial class (its id and target model). The two are taught together.
fn ef_designer_of(path: &str) -> Option<String> {
    path.strip_suffix(".Designer.cs")
        .map(|base| format!("{base}.cs"))
}

fn database_edges(
    files: &[FileNode],
    code_edges: &[(String, String)],
    contexts: &BTreeSet<String>,
) -> (Vec<Edge>, Vec<(String, String)>) {
    let mut file_edges = Vec::new();
    let mut symbol_edges = Vec::new();
    let mut link = |from_file: &str, from: String, to_file: &str, to: String| {
        if from_file != to_file {
            file_edges.push(Edge {
                from: from_file.to_string(),
                to: to_file.to_string(),
                type_only: false,
            });
        }
        symbol_edges.push((from, to));
    };

    // Table → (file, model); a Prisma client's accessor (`book` for Book) → table.
    let mut models: HashMap<&str, (&str, &str)> = HashMap::new();
    let mut accessors: HashMap<String, &str> = HashMap::new();
    for file in files.iter().filter(|f| !f.test) {
        for (table, model) in file.tables.iter().filter(|(_, m)| !m.is_empty()) {
            models.insert(table, (&file.path, model));
            if file.language == "prisma" {
                let mut chars = model.chars();
                if let Some(first) = chars.next() {
                    accessors.insert(first.to_lowercase().chain(chars).collect(), table);
                }
            }
        }
    }
    if models.is_empty() {
        return (file_edges, symbol_edges);
    }

    // Migrations: SQL files, or code in a migrations folder, that touch tables and define none.
    let mut migrations: Vec<&FileNode> = files
        .iter()
        .filter(|f| {
            !f.test
                && ef_designer_of(&f.path).is_none()
                && !f.tables.is_empty()
                && f.tables.values().all(String::is_empty)
                && (f.language == "sql"
                    || f.path.to_lowercase().contains("migration")
                    // Alembic (#131): alembic/versions/0001_links.py.
                    || f.path.split('/').any(|d| d == "versions"))
        })
        .collect();
    migrations.sort_by(|a, b| a.path.cmp(&b.path));
    // Prisma: one folder per migration under migrations/; Drizzle and TypeORM: files side by side.
    let folder = |path: &str| match path.find("migrations/") {
        Some(i) => path[..i].to_string(),
        None => path.rsplit_once('/').map_or("", |(dir, _)| dir).to_string(),
    };
    let mut first_migration: HashMap<&str, &str> = HashMap::new();
    // Django (#130): the test database is built by running every migration, so code that uses a
    // model needs the model's last migration (which needs the ones before it).
    let mut last_migration: HashMap<&str, &str> = HashMap::new();
    for (i, migration) in migrations.iter().enumerate() {
        for table in migration.tables.keys() {
            if let Some((file, model)) = models.get(table.as_str()) {
                link(
                    &migration.path,
                    migration.path.clone(),
                    file,
                    format!("{file}#{model}"),
                );
                first_migration.entry(table).or_insert(&migration.path);
                last_migration.insert(table, &migration.path);
            }
        }
        if let Some(previous) = i.checked_sub(1).map(|p| migrations[p])
            && folder(&previous.path) == folder(&migration.path)
        {
            link(
                &migration.path,
                migration.path.clone(),
                &previous.path,
                previous.path.clone(),
            );
        }
    }

    // EF Core (#135): a migration and its designer file need each other (one partial class).
    let migration_paths: BTreeSet<&str> = migrations.iter().map(|m| m.path.as_str()).collect();
    let mut designers = Vec::new();
    for file in files.iter().filter(|f| !f.test) {
        if let Some(base) =
            ef_designer_of(&file.path).filter(|b| migration_paths.contains(b.as_str()))
        {
            link(&file.path, file.path.clone(), &base, base.clone());
            link(&base, base.clone(), &file.path, file.path.clone());
            designers.push(file.path.as_str());
        }
    }

    // Model ids → their table; files that hold models or migrations don't query them.
    let tables_of: HashMap<String, &str> = models
        .iter()
        .map(|(table, (file, model))| (format!("{file}#{model}"), *table))
        .collect();
    let schema_files: BTreeSet<&str> = models
        .values()
        .map(|(file, _)| *file)
        .chain(migrations.iter().map(|m| m.path.as_str()))
        .chain(designers)
        .chain(contexts.iter().map(String::as_str))
        .collect();
    let in_schema = |id: &str| schema_files.contains(id.split('#').next().unwrap_or(id));

    for file in files
        .iter()
        .filter(|f| matches!(f.language, "typescript" | "javascript") && !f.test)
    {
        for sym in &file.symbols {
            for table in sym.outer_members.iter().filter_map(|m| accessors.get(m)) {
                let (schema, model) = models[table];
                let from = format!("{}#{}", file.path, sym.name);
                link(
                    &file.path,
                    from.clone(),
                    schema,
                    format!("{schema}#{model}"),
                );
                if let Some(migration) = first_migration.get(table) {
                    link(&file.path, from, migration, migration.to_string());
                }
            }
        }
    }
    for (from, to) in code_edges.iter().filter(|(from, _)| !in_schema(from)) {
        let from_file = from.split('#').next().unwrap_or(from);
        // EF Core (#135) too: Migrate() refuses a model ahead of the migrations (the snapshot,
        // which comes last, holds the whole model).
        let migrations = if from_file.ends_with(".py") || from_file.ends_with(".cs") {
            &last_migration
        } else {
            &first_migration
        };
        let Some(migration) = tables_of.get(to).and_then(|t| migrations.get(t)) else {
            continue;
        };
        link(from_file, from.clone(), migration, migration.to_string());
    }
    (file_edges, symbol_edges)
}

/// Tarjan's strongly connected components, then the longest path to a leaf as the layer.
fn layers(files: &[FileNode], edges: &[Edge]) -> (Vec<Vec<String>>, Vec<Vec<String>>) {
    let nodes: Vec<&str> = files
        .iter()
        .filter(|f| !f.test)
        .map(|f| f.path.as_str())
        .collect();
    let index: HashMap<&str, usize> = nodes.iter().enumerate().map(|(i, n)| (*n, i)).collect();
    let mut adj = vec![Vec::new(); nodes.len()];
    for e in edges {
        if let (Some(&a), Some(&b)) = (index.get(e.from.as_str()), index.get(e.to.as_str())) {
            adj[a].push(b);
        }
    }

    struct Tarjan<'a> {
        adj: &'a [Vec<usize>],
        index: Vec<Option<usize>>,
        low: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        next: usize,
        components: Vec<Vec<usize>>,
    }
    impl Tarjan<'_> {
        fn visit(&mut self, v: usize) {
            self.index[v] = Some(self.next);
            self.low[v] = self.next;
            self.next += 1;
            self.stack.push(v);
            self.on_stack[v] = true;
            for i in 0..self.adj[v].len() {
                let w = self.adj[v][i];
                match self.index[w] {
                    None => {
                        self.visit(w);
                        self.low[v] = self.low[v].min(self.low[w]);
                    }
                    Some(wi) if self.on_stack[w] => self.low[v] = self.low[v].min(wi),
                    _ => {}
                }
            }
            if Some(self.low[v]) == self.index[v] {
                let mut component = Vec::new();
                while let Some(w) = self.stack.pop() {
                    self.on_stack[w] = false;
                    component.push(w);
                    if w == v {
                        break;
                    }
                }
                self.components.push(component);
            }
        }
    }
    let n = nodes.len();
    let mut t = Tarjan {
        adj: &adj,
        index: vec![None; n],
        low: vec![0; n],
        on_stack: vec![false; n],
        stack: Vec::new(),
        next: 0,
        components: Vec::new(),
    };
    for v in 0..n {
        if t.index[v].is_none() {
            t.visit(v);
        }
    }

    // Tarjan emits components in reverse topological order: dependencies come first.
    let mut component_of = vec![0; n];
    for (c, members) in t.components.iter().enumerate() {
        for &m in members {
            component_of[m] = c;
        }
    }
    let mut layer_of = vec![0usize; t.components.len()];
    for (c, members) in t.components.iter().enumerate() {
        layer_of[c] = members
            .iter()
            .flat_map(|&m| &adj[m])
            .map(|&w| component_of[w])
            .filter(|&d| d != c)
            .map(|d| layer_of[d] + 1)
            .max()
            .unwrap_or(0);
    }

    let mut layers: Vec<Vec<String>> = Vec::new();
    for (c, members) in t.components.iter().enumerate() {
        let layer = layer_of[c];
        if layers.len() <= layer {
            layers.resize(layer + 1, Vec::new());
        }
        layers[layer].extend(members.iter().map(|&m| nodes[m].to_string()));
    }
    for layer in &mut layers {
        layer.sort();
    }
    let mut cycles: Vec<Vec<String>> = t
        .components
        .iter()
        .filter(|members| members.len() > 1)
        .map(|members| {
            let mut c: Vec<String> = members.iter().map(|&m| nodes[m].to_string()).collect();
            c.sort();
            c
        })
        .collect();
    cycles.sort();
    (cycles, layers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, content) in files {
            let full = dir.path().join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, content).unwrap();
        }
        dir
    }

    #[test]
    fn resolves_imports_like_node_and_typescript() {
        let known: BTreeSet<&str> = ["src/a.ts", "src/lib/index.ts", "src/view.tsx", "src/raw.js"]
            .into_iter()
            .collect();
        assert_eq!(
            resolve("src/b.ts", "./a.js", &known).as_deref(),
            Some("src/a.ts")
        );
        assert_eq!(
            resolve("src/b.ts", "./a", &known).as_deref(),
            Some("src/a.ts")
        );
        assert_eq!(
            resolve("src/b.ts", "./lib", &known).as_deref(),
            Some("src/lib/index.ts")
        );
        assert_eq!(
            resolve("src/x/b.ts", "../view.js", &known).as_deref(),
            Some("src/view.tsx")
        );
        assert_eq!(
            resolve("src/b.ts", "./raw.js", &known).as_deref(),
            Some("src/raw.js")
        );
        assert_eq!(resolve("src/b.ts", "./missing", &known), None);
        assert_eq!(package_name("@nestjs/core/injector"), "@nestjs/core");
        assert_eq!(package_name("express"), "express");
    }

    #[test]
    fn module_augmentations_order_what_uses_them() {
        let dir = project(&[
            (
                "src/store.ts",
                "export class LinksStore { private links = new Map(); size() { return this.links.size; } }
",
            ),
            (
                "src/plugin.ts",
                "import { LinksStore } from './store.js';
declare module 'fastify' { interface FastifyInstance { links: LinksStore } }
export const storePlugin = async (app: any) => { app.decorate('links', new LinksStore()); };
",
            ),
            (
                "src/routes.ts",
                "export const routes = async (app: any) => { app.get('/', async () => app.links.size()); };
",
            ),
        ]);
        let g = build(dir.path()).unwrap();
        // The routes use app.links, which only the plugin adds.
        assert!(g.symbol_edges.contains(&(
            "src/routes.ts#routes".into(),
            "src/plugin.ts#storePlugin".into()
        )));
        // this.links is the store's own field, not the augmented member.
        assert!(
            !g.symbol_edges
                .iter()
                .any(|(from, to)| from.starts_with("src/store.ts")
                    && to.starts_with("src/plugin.ts"))
        );
    }

    #[test]
    fn go_packages_methods_and_interfaces() {
        let dir = project(&[
            ("go.mod", "module example.com/app\n\ngo 1.26\n"),
            (
                "store/store.go",
                "package store\n\ntype Saver interface {\n\tSave(n int) error\n}\n\ntype Memory struct{ items []int }\n\nfunc New() *Memory { return &Memory{} }\n",
            ),
            (
                "store/save.go",
                "package store\n\nfunc (m *Memory) Save(n int) error {\n\tm.items = append(m.items, n)\n\treturn nil\n}\n\nfunc (m *Memory) Count() int { return len(m.items) }\n",
            ),
            (
                "store/store_test.go",
                "package store\n\nimport \"testing\"\n\nfunc TestSave(t *testing.T) { _ = New().Save(1) }\n",
            ),
            (
                "main.go",
                "package main\n\nimport (\n\t\"fmt\"\n\n\t\"example.com/app/store\"\n)\n\nfunc main() {\n\tm := store.New()\n\tfmt.Println(m.Count())\n}\n",
            ),
        ]);
        let g = build(dir.path()).unwrap();
        let has = |from: &str, to: &str| g.symbol_edges.contains(&(from.into(), to.into()));
        // A method in another file of the package needs its type, found without an import.
        assert!(has("store/save.go#Memory.Save", "store/store.go#Memory"));
        // New hands a *Memory on, maybe as a Saver: it needs the interface's method, not Count.
        assert!(has("store/store.go#New", "store/save.go#Memory.Save"));
        assert!(!has("store/store.go#New", "store/save.go#Memory.Count"));
        // main imports the package's files, and calls Count on a value it didn't name the type of.
        assert!(has("main.go#main", "store/store.go#New"));
        assert!(has("main.go#main", "store/save.go#Memory.Count"));
        let main = g.files.iter().find(|f| f.path == "main.go").unwrap();
        let resolved: Vec<_> = main
            .imports
            .iter()
            .filter_map(|i| i.resolved.as_deref())
            .collect();
        assert_eq!(resolved, ["store/save.go", "store/store.go"]);
        assert!(g.external.contains_key("fmt"));
        assert!(
            g.files
                .iter()
                .any(|f| f.path == "store/store_test.go" && f.test)
        );
        // Same-package files depend on each other in the file graph too.
        assert!(
            g.edges
                .iter()
                .any(|e| e.from == "store/save.go" && e.to == "store/store.go")
        );
    }

    #[test]
    fn layers_cycles_and_symbol_edges() {
        let dir = project(&[
            ("src/types.ts", "export interface User { id: string }\n"),
            (
                "src/a.ts",
                "import { b } from './b.js';\nexport const a = () => b();\n",
            ),
            (
                "src/b.ts",
                "import { a } from './a.js';\nexport const b = () => a();\n",
            ),
            (
                "src/service.ts",
                "import type { User } from './types.js';\nimport { a } from './a.js';\nexport function load(u: User) { return a(); }\nexport function unused() {}\n",
            ),
            (
                "src/main.ts",
                "import { load } from './service.js';\nimport express from 'express';\nload({ id: '1' });\n",
            ),
            (
                "tests/service.test.ts",
                "import { load } from '../src/service.js';\n",
            ),
            ("src/broken.ts", "import x from './generated/client.js';\n"),
        ]);
        let g = build(dir.path()).unwrap();

        assert_eq!(
            g.cycles,
            vec![vec!["src/a.ts".to_string(), "src/b.ts".to_string()]]
        );
        assert_eq!(
            g.layers,
            vec![
                vec!["src/a.ts", "src/b.ts", "src/broken.ts", "src/types.ts"],
                vec!["src/service.ts"],
                vec!["src/main.ts"],
            ]
        );
        assert!(
            g.symbol_edges
                .contains(&("src/service.ts#load".into(), "src/types.ts#User".into()))
        );
        assert!(
            g.symbol_edges
                .contains(&("src/service.ts#load".into(), "src/a.ts#a".into()))
        );
        assert!(
            !g.symbol_edges
                .iter()
                .any(|(from, _)| from == "src/service.ts#unused")
        );
        assert_eq!(
            g.external.get("express"),
            Some(&vec!["src/main.ts".to_string()])
        );
        assert_eq!(g.unresolved.len(), 1);
        assert!(
            g.files
                .iter()
                .find(|f| f.path == "tests/service.test.ts")
                .unwrap()
                .test
        );
        let type_edge = g.edges.iter().find(|e| e.to == "src/types.ts").unwrap();
        assert!(type_edge.type_only);
    }

    #[test]
    fn test_files() {
        for p in [
            "tests/a.ts",
            "src/a.test.ts",
            "src/__tests__/a.ts",
            "src/a.spec.tsx",
        ] {
            assert!(is_test_file(p), "{p}");
        }
        for p in ["src/testing-utils.ts", "src/contest.ts"] {
            assert!(!is_test_file(p), "{p}");
        }
    }
}
