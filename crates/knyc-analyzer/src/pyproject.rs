//! Python packages (#127): a folder with a `pyproject.toml` (PEP 621, PEP 735 groups, Poetry) or a
//! `requirements*.txt`. Its dependencies install into a `.venv` in that folder; the runner puts
//! the venv's scripts first in PATH, so the same command lines work in cmd and sh, on the machine
//! and in a container (knyc-runner `python_path`).

use crate::scan::{Commands, Package};
use crate::walk::Walk;
use std::collections::BTreeMap;

/// Dependency groups (extras, PEP 735 groups, Poetry groups) that hold what the tests need.
const DEV_GROUPS: [&str; 4] = ["dev", "test", "tests", "testing"];

/// Requirement files for development, next to `requirements.txt`.
const DEV_REQUIREMENTS: [&str; 6] = [
    "requirements-dev.txt",
    "requirements_dev.txt",
    "dev-requirements.txt",
    "requirements-test.txt",
    "requirements/dev.txt",
    "requirements/test.txt",
];

/// The build of a step (#127): every source module compiles and imports (no `.pyc` written), so
/// a syntax error or an import of something not written yet fails like a TypeScript error. Tests,
/// `conftest.py`, `setup.py` and `__main__.py` aren't imported, nor Alembic's `env.py` and
/// migrations (#131: they only run inside Alembic; the folder with `script.py.mako` holds them).
pub const BUILD: &str = "python -c \"import importlib,pathlib,sys;sys.dont_write_bytecode=True;sys.path.insert(0,'.');skip={'.venv','venv','tests','test','node_modules','build','dist'};files=[p for p in pathlib.Path('.').rglob('*.py') if not skip&set(p.parts) and not p.parts[0].startswith('.') and p.name not in('setup.py','conftest.py','__main__.py') and not p.name.startswith('test_') and not p.name.endswith('_test.py')];[compile(p.read_bytes(),str(p),'exec') for p in files];[importlib.import_module('.'.join(p.with_suffix('').parts).removesuffix('.__init__')) for p in files if p.parts!=('__init__.py',) and not any((d/'script.py.mako').exists() for d in(p.parent,p.parent.parent))]\"";

fn join(root: &str, name: &str) -> String {
    if root == "." {
        name.to_string()
    } else {
        format!("{root}/{name}")
    }
}

fn read(walked: &Walk, path: &str) -> Option<String> {
    let file = walked.files.iter().find(|f| f.path == path)?;
    std::fs::read_to_string(&file.abs).ok()
}

/// "FastAPI[standard]>=0.115; python_version<'3.13'" → ("fastapi", ">=0.115; python_version<'3.13'").
fn requirement(line: &str) -> Option<(String, String)> {
    let line = line.split(" #").next()?.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with('-') {
        return None;
    }
    let end = line
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .unwrap_or(line.len());
    let name = line[..end].to_lowercase().replace('_', "-");
    if name.is_empty() {
        return None;
    }
    let rest = line[end..].trim_start();
    // Extras are part of what's installed, not of the version.
    let spec = match rest.strip_prefix('[') {
        Some(after) => after.split_once(']').map_or("", |(_, s)| s).trim(),
        None => rest,
    };
    Some((name, spec.to_string()))
}

fn strings(value: Option<&toml::Value>) -> Vec<String> {
    value
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// What a `pyproject.toml` declares: its name, Python version, and requirements (runtime, dev).
#[derive(Default)]
struct Declared {
    name: Option<String>,
    requires_python: Option<String>,
    runtime: Vec<String>,
    dev: Vec<String>,
    /// Anything to install from (not only tool settings).
    package: bool,
}

fn declared(text: &str) -> Declared {
    let Ok(doc) = text.parse::<toml::Table>() else {
        return Declared::default();
    };
    let mut out = Declared::default();
    if let Some(project) = doc.get("project").and_then(|p| p.as_table()) {
        out.package = true;
        out.name = project
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        out.requires_python = project
            .get("requires-python")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        out.runtime = strings(project.get("dependencies"));
        if let Some(extras) = project
            .get("optional-dependencies")
            .and_then(|v| v.as_table())
        {
            for group in DEV_GROUPS {
                out.dev.extend(strings(extras.get(group)));
            }
        }
    }
    if let Some(groups) = doc.get("dependency-groups").and_then(|v| v.as_table()) {
        out.package = true;
        for group in DEV_GROUPS {
            out.dev.extend(strings(groups.get(group)));
        }
    }
    // Poetry: names only (its "^1.2" isn't pip's syntax).
    if let Some(poetry) = doc
        .get("tool")
        .and_then(|t| t.get("poetry"))
        .and_then(|p| p.as_table())
    {
        out.package = true;
        out.name = out.name.or_else(|| {
            poetry
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
        let names = |table: Option<&toml::Value>| -> Vec<String> {
            table
                .and_then(|t| t.as_table())
                .map(|t| t.keys().filter(|k| *k != "python").cloned().collect())
                .unwrap_or_default()
        };
        if let Some(python) = poetry
            .get("dependencies")
            .and_then(|d| d.get("python"))
            .and_then(|v| v.as_str())
        {
            out.requires_python
                .get_or_insert_with(|| python.to_string());
        }
        out.runtime.extend(names(poetry.get("dependencies")));
        out.dev.extend(names(poetry.get("dev-dependencies")));
        for group in DEV_GROUPS {
            out.dev.extend(names(
                poetry
                    .get("group")
                    .and_then(|g| g.get(group))
                    .and_then(|g| g.get("dependencies")),
            ));
        }
    }
    out
}

/// Package folders: those with a `pyproject.toml` that declares something to install, or a
/// `requirements.txt`.
pub fn read_python_packages(walked: &Walk) -> Vec<Package> {
    let mut roots: Vec<String> = walked
        .files
        .iter()
        .filter_map(|f| {
            let (dir, name) = f.path.rsplit_once('/').unwrap_or((".", &f.path));
            matches!(name, "pyproject.toml" | "requirements.txt").then(|| dir.to_string())
        })
        .collect();
    roots.sort();
    roots.dedup();
    let mut packages = Vec::new();
    for root in roots {
        let declared = read(walked, &join(&root, "pyproject.toml"))
            .map(|t| declared(&t))
            .unwrap_or_default();
        let requirements = |files: &[&str]| -> Vec<String> {
            files
                .iter()
                .filter_map(|f| read(walked, &join(&root, f)))
                .flat_map(|t| t.lines().map(str::to_string).collect::<Vec<_>>())
                .collect()
        };
        let runtime_file = requirements(&["requirements.txt"]);
        let dev_files = requirements(&DEV_REQUIREMENTS);
        if !declared.package && !walked.has(&join(&root, "requirements.txt")) {
            continue;
        }
        let map = |lines: &[String]| -> BTreeMap<String, String> {
            lines.iter().filter_map(|l| requirement(l)).collect()
        };
        let mut dependencies = map(&declared.runtime);
        dependencies.extend(map(&runtime_file));
        let mut dev_dependencies = map(&declared.dev);
        dev_dependencies.extend(map(&dev_files));
        packages.push(Package {
            root,
            name: declared.name,
            package_manager: "pip",
            module_type: "python",
            typescript: false,
            node_engine: None,
            scripts: BTreeMap::new(),
            dependencies,
            dev_dependencies,
            workspaces: false,
            language: "python",
            python_requires: declared.requires_python,
            go_version: None,
            dotnet_version: None,
        });
    }
    packages
}

/// Install, build and test for a Python package. The install makes the venv and installs the
/// dependencies only (not the project itself, which runs from its folder): from the requirement
/// files when there are, else what `pyproject.toml` lists. `pip` runs from the venv: the runner
/// puts `.venv`'s scripts first in PATH, and `pip` is looked up after the venv exists.
pub fn python_commands(walked: &Walk, package: &Package) -> Commands {
    let root = &package.root;
    let has = |name: &str| walked.has(&join(root, name));
    let quoted = |lines: Vec<String>| -> Vec<String> {
        lines
            .into_iter()
            .filter(|l| requirement(l).is_some())
            // Environment markers quote with ": PEP 508 takes ' too, and cmd keeps it.
            .map(|l| format!("\"{}\"", l.trim().replace('"', "'")))
            .collect()
    };
    let declared = read(walked, &join(root, "pyproject.toml"))
        .map(|t| declared(&t))
        .unwrap_or_default();
    let mut args = Vec::new();
    if has("requirements.txt") {
        args.push("-r requirements.txt".to_string());
    } else {
        args.extend(quoted(declared.runtime));
    }
    let dev_files: Vec<_> = DEV_REQUIREMENTS.iter().filter(|f| has(f)).collect();
    if dev_files.is_empty() {
        args.extend(quoted(declared.dev));
    } else {
        args.extend(dev_files.iter().map(|f| format!("-r {f}")));
    }
    let install = if args.is_empty() {
        "python -m venv .venv".to_string()
    } else {
        format!("python -m venv .venv && pip install {}", args.join(" "))
    };
    let run = python_run(walked, root);
    // Django (#130): models can't be imported before `django.setup()`, which needs the settings;
    // until a step has written them, the modules are only compiled.
    let build = match django_settings(walked, root) {
        Some(settings) => BUILD
            .replacen(
                "sys.path.insert(0,'.');",
                &format!(
                    "sys.path.insert(0,'.');import os;os.environ.setdefault('DJANGO_SETTINGS_MODULE','{settings}');dj=pathlib.Path(*'{settings}'.split('.')).with_suffix('.py').exists();dj and __import__('django').setup();"
                ),
                1,
            )
            .replacen("for p in files if p.parts", "for p in files if dj and p.parts", 1),
        None => BUILD.to_string(),
    };
    let pytest = package.dev_dependencies.contains_key("pytest")
        || package.dependencies.contains_key("pytest");
    Commands {
        root: root.clone(),
        install: Some(install),
        build: Some(build),
        test: pytest.then(|| "python -m pytest".to_string()),
        run,
    }
}

/// Where the server listens: `KNYC_HOST` (0.0.0.0 in a container) and `PORT`, as KnYC's HTTP checks
/// give them. A launcher in Python, so the line is the same in cmd and sh.
const HOST: &str = "os.environ.get('KNYC_HOST','127.0.0.1')";
const PORT: &str = "int(os.environ.get('PORT','8000'))";

/// The settings module `manage.py` points Django at (`library.settings`), if it's a Django project.
fn django_settings(walked: &Walk, root: &str) -> Option<String> {
    let text = read(walked, &join(root, "manage.py"))?;
    let rest = &text[text.find("DJANGO_SETTINGS_MODULE")? + "DJANGO_SETTINGS_MODULE".len()..];
    let quoted =
        rest.trim_start_matches(|c: char| c == '"' || c == '\'' || c == ',' || c.is_whitespace());
    let module: String = quoted
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '.')
        .collect();
    (!module.is_empty()).then_some(module)
}

/// How the package's server starts (#127): FastAPI with uvicorn, Flask's own server, Django's
/// `manage.py runserver`. None when there's no app object to point at.
fn python_run(walked: &Walk, root: &str) -> Option<String> {
    let prefix = if root == "." {
        String::new()
    } else {
        format!("{root}/")
    };
    let sources: Vec<_> = walked
        .files
        .iter()
        .filter(|f| f.path.ends_with(".py") && f.path.starts_with(&prefix))
        .map(|f| &f.path[prefix.len()..])
        .filter(|p| {
            let name = p.rsplit('/').next().unwrap_or(p);
            !name.starts_with("test_")
                && !name.ends_with("_test.py")
                && !p.split('/').any(|d| d == "tests")
        })
        .collect();
    if sources.contains(&"manage.py") {
        return Some(format!(
            // The database is migrated first (#130): a fresh SQLite file has no tables.
            "python -c \"import os,runpy,sys;sys.argv=['manage.py','migrate','--noinput','-v','0'];runpy.run_path('manage.py',run_name='__main__');sys.argv=['manage.py','runserver','--noreload',{HOST}+':'+str({PORT})];runpy.run_path('manage.py',run_name='__main__')\""
        ));
    }
    // An Alembic project (#131): a fresh SQLite file has no tables, so the migrations run first.
    let migrate = if walked.has(&format!("{prefix}alembic.ini")) {
        "__import__('alembic.config').config.main(argv=['upgrade','head']);"
    } else {
        ""
    };
    let texts: Vec<_> = sources
        .iter()
        .filter_map(|path| Some((*path, read(walked, &format!("{prefix}{path}"))?)))
        .collect();
    // `app = FastAPI(` / `app = Flask(__name__)` at the top of a module.
    for (class, server) in [("FastAPI", "uvicorn"), ("Flask", "flask")] {
        // Or `app = create_app()`, with `def create_app() -> Flask:` in any module (a factory in
        // the package, the app in `wsgi.py`).
        let mut makers = vec![class.to_string()];
        makers.extend(texts.iter().flat_map(|(_, text)| {
            text.lines().filter_map(|line| {
                let rest = line.strip_prefix("def ")?;
                let (name, _) = rest.split_once('(')?;
                rest.trim_end()
                    .trim_end_matches(':')
                    .ends_with(&format!("-> {class}"))
                    .then(|| name.trim().to_string())
            })
        }));
        for (path, text) in &texts {
            let Some(var) = text.lines().find_map(|line| {
                let (name, value) = line.split_once('=')?;
                let name = name.trim();
                let assigned = name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                    && !name.is_empty()
                    && !line.starts_with(char::is_whitespace);
                let value = value.trim_start();
                (assigned && makers.iter().any(|m| value.starts_with(&format!("{m}("))))
                    .then(|| name.to_string())
            }) else {
                continue;
            };
            let module = path
                .trim_end_matches(".py")
                .trim_end_matches("/__init__")
                .replace('/', ".");
            return Some(match server {
                "uvicorn" => format!(
                    "python -c \"import os,uvicorn;{migrate}uvicorn.run('{module}:{var}',host={HOST},port={PORT})\""
                ),
                _ => format!(
                    "python -c \"import importlib,os;{migrate}importlib.import_module('{module}').{var}.run(host={HOST},port={PORT})\""
                ),
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requirements_lines() {
        assert_eq!(
            requirement("FastAPI==0.115"),
            Some(("fastapi".into(), "==0.115".into()))
        );
        assert_eq!(
            requirement("uvicorn[standard]>=0.30 ; python_version < \"3.13\""),
            Some((
                "uvicorn".into(),
                ">=0.30 ; python_version < \"3.13\"".into()
            ))
        );
        assert_eq!(
            requirement("Django_Ninja"),
            Some(("django-ninja".into(), "".into()))
        );
        assert_eq!(requirement("# a comment"), None);
        assert_eq!(requirement("-r base.txt"), None);
        assert_eq!(
            requirement("pytest  # tests"),
            Some(("pytest".into(), "".into()))
        );
    }

    #[test]
    fn pyproject_pep621_groups_and_poetry() {
        let pep621 = declared(
            r#"
[project]
name = "notes"
requires-python = ">=3.12"
dependencies = ["fastapi==0.164.0", "pydantic>=2"]
[project.optional-dependencies]
dev = ["pytest==9.2.0"]
docs = ["mkdocs"]
[dependency-groups]
test = ["httpx"]
"#,
        );
        assert_eq!(pep621.name.as_deref(), Some("notes"));
        assert_eq!(pep621.requires_python.as_deref(), Some(">=3.12"));
        assert_eq!(pep621.runtime, ["fastapi==0.164.0", "pydantic>=2"]);
        assert_eq!(pep621.dev, ["pytest==9.2.0", "httpx"]);

        let poetry = declared(
            "[tool.poetry]\nname = \"shop\"\n[tool.poetry.dependencies]\npython = \"^3.11\"\nflask = \"^3.0\"\n[tool.poetry.group.dev.dependencies]\npytest = \"^8\"\n",
        );
        assert_eq!(poetry.requires_python.as_deref(), Some("^3.11"));
        assert_eq!(poetry.runtime, ["flask"]);
        assert_eq!(poetry.dev, ["pytest"]);

        let tools_only = declared("[tool.ruff]\nline-length = 100\n");
        assert!(!tools_only.package);
    }
}
