//! .NET projects (#134): a solution (`.sln` / `.slnx`) is a package, with the projects under its
//! folder; a project (`.csproj`) outside any solution is one too. Commands are the `dotnet` CLI's
//! on that file. Each test project (it references the test SDK or a test framework) has its own
//! test runner, rooted at its folder: `dotnet test` there writes its own report.

use crate::scan::{Commands, Package, parent};
use crate::walk::Walk;
use regex::Regex;
use std::collections::BTreeMap;
use std::sync::LazyLock;

static PACKAGE_REFERENCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]*)")?"#)
        .expect("valid regex")
});
static TARGET_FRAMEWORK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<TargetFrameworks?>\s*net(\d+)\.(\d+)").expect("valid regex"));

/// What the scan reads from a project file.
#[derive(Debug, PartialEq)]
pub struct Project {
    /// Relative to the walked root.
    pub path: String,
    pub web: bool,
    pub test: bool,
    /// "10.0" from `<TargetFramework>net10.0</TargetFramework>`.
    pub framework: Option<String>,
    pub references: BTreeMap<String, String>,
}

pub fn parse_project(path: &str, text: &str) -> Project {
    let references: BTreeMap<String, String> = PACKAGE_REFERENCE
        .captures_iter(text)
        .map(|c| {
            (
                c[1].to_string(),
                c.get(2).map_or(String::new(), |v| v.as_str().to_string()),
            )
        })
        .collect();
    let test = references.keys().any(|r| {
        matches!(
            r.as_str(),
            "Microsoft.NET.Test.Sdk"
                | "xunit"
                | "xunit.v3"
                | "NUnit"
                | "MSTest"
                | "MSTest.TestFramework"
        )
    }) || text.contains("<IsTestProject>true</IsTestProject>");
    Project {
        path: path.to_string(),
        web: text.contains("Microsoft.NET.Sdk.Web"),
        test,
        framework: TARGET_FRAMEWORK
            .captures(text)
            .map(|c| format!("{}.{}", &c[1], &c[2])),
        references,
    }
}

fn projects(walked: &Walk) -> Vec<Project> {
    walked
        .files
        .iter()
        .filter(|f| f.path.ends_with(".csproj"))
        .filter_map(|f| {
            Some(parse_project(
                &f.path,
                &std::fs::read_to_string(&f.abs).ok()?,
            ))
        })
        .collect()
}

fn under(path: &str, root: &str) -> bool {
    root == "." || path.starts_with(&format!("{root}/"))
}

/// The solutions and the projects no solution's folder holds.
fn package_files(walked: &Walk) -> Vec<String> {
    let solutions: Vec<String> = walked
        .files
        .iter()
        .filter(|f| f.path.ends_with(".sln") || f.path.ends_with(".slnx"))
        .map(|f| f.path.clone())
        .collect();
    let mut out = solutions.clone();
    out.extend(
        walked
            .files
            .iter()
            .filter(|f| f.path.ends_with(".csproj"))
            .filter(|f| !solutions.iter().any(|s| under(&f.path, &parent(s))))
            .map(|f| f.path.clone()),
    );
    out
}

pub fn read_dotnet_packages(walked: &Walk) -> Vec<Package> {
    let projects = projects(walked);
    package_files(walked)
        .into_iter()
        .map(|file| {
            let root = parent(&file);
            let mine: Vec<&Project> = projects
                .iter()
                .filter(|p| {
                    if file.ends_with(".csproj") {
                        p.path == file
                    } else {
                        under(&p.path, &root)
                    }
                })
                .collect();
            let mut dependencies = BTreeMap::new();
            let mut dev_dependencies = BTreeMap::new();
            for project in &mine {
                let into = if project.test {
                    &mut dev_dependencies
                } else {
                    &mut dependencies
                };
                into.extend(project.references.clone());
            }
            let name = file
                .rsplit('/')
                .next()
                .unwrap_or(&file)
                .rsplit_once('.')
                .map(|(n, _)| n.to_string());
            Package {
                root,
                name,
                package_manager: "dotnet",
                module_type: "dotnet",
                typescript: false,
                node_engine: None,
                scripts: BTreeMap::new(),
                dependencies,
                dev_dependencies,
                workspaces: false,
                language: "csharp",
                python_requires: None,
                go_version: None,
                dotnet_version: mine
                    .iter()
                    .filter_map(|p| p.framework.clone())
                    .max_by(|a, b| version_key(a).cmp(&version_key(b))),
            }
        })
        .collect()
}

fn version_key(v: &str) -> (u32, u32) {
    let mut parts = v.split('.').map(|p| p.parse().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

/// The package's solution or project file, relative to its root.
fn package_file(walked: &Walk, package: &Package) -> Option<String> {
    package_files(walked)
        .into_iter()
        .find(|f| parent(f) == package.root)
        .map(|f| f.rsplit('/').next().unwrap_or(&f).to_string())
}

/// `dotnet restore`, `dotnet build`, `dotnet test` on the solution, and `dotnet run` on its web
/// project (else its only program that isn't a test).
pub fn dotnet_commands(walked: &Walk, package: &Package) -> Commands {
    let file = package_file(walked, package).unwrap_or_default();
    let on = |verb: &str| {
        if file.is_empty() {
            format!("dotnet {verb}")
        } else {
            format!("dotnet {verb} {file}")
        }
    };
    let projects: Vec<Project> = projects(walked)
        .into_iter()
        .filter(|p| under(&p.path, &package.root) && !p.test)
        .collect();
    let runnable: Vec<&Project> = match projects.iter().filter(|p| p.web).collect::<Vec<_>>() {
        web if !web.is_empty() => web,
        _ => projects.iter().collect(),
    };
    let run = match runnable.as_slice() {
        [only] => {
            let relative = if package.root == "." {
                only.path.clone()
            } else {
                only.path[package.root.len() + 1..].to_string()
            };
            // No launch profile: launchSettings.json's URLs would win over the port KnYC gives (#135).
            Some(format!(
                "dotnet run --no-launch-profile --project {relative}"
            ))
        }
        _ => None,
    };
    Commands {
        root: package.root.clone(),
        install: Some(on("restore")),
        build: Some(on("build")),
        test: Some(on("test")),
        run,
    }
}

/// The folders of the test projects: `dotnet test` runs from each.
pub fn test_project_roots(walked: &Walk) -> Vec<String> {
    projects(walked)
        .into_iter()
        .filter(|p| p.test)
        .map(|p| parent(&p.path))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csproj_facts() {
        let api = parse_project(
            "src/Notes.Api/Notes.Api.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup>
  <ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="10.0.1" /></ItemGroup>
</Project>"#,
        );
        assert!(api.web && !api.test);
        assert_eq!(api.framework.as_deref(), Some("10.0"));
        assert_eq!(
            api.references["Microsoft.EntityFrameworkCore.Sqlite"],
            "10.0.1"
        );
        let tests = parse_project(
            "tests/T/T.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net9.0;net10.0</TargetFrameworks></PropertyGroup>
<ItemGroup><PackageReference Include="xunit" Version="2.9.3" /><PackageReference Include="coverlet.collector" /></ItemGroup></Project>"#,
        );
        assert!(tests.test && !tests.web);
        assert_eq!(tests.framework.as_deref(), Some("9.0"));
        assert_eq!(tests.references["coverlet.collector"], "");
    }
}
