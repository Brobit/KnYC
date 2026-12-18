//! Go modules (#132): a `go.mod` is a package (the module path is its name, the `require` lines
//! its dependencies), with the go command's own install, build, test and run.

use crate::scan::{Commands, Package};
use crate::walk::Walk;
use std::collections::BTreeMap;

fn parent(path: &str) -> String {
    path.rsplit_once('/')
        .map_or_else(|| ".".to_string(), |(dir, _)| dir.to_string())
}

/// What a go.mod declares: the module path, the `go` line and the required modules.
#[derive(Debug, Default, PartialEq)]
pub struct GoMod {
    pub module: String,
    pub go: Option<String>,
    pub require: BTreeMap<String, String>,
}

pub fn parse_go_mod(text: &str) -> GoMod {
    let mut parsed = GoMod::default();
    let mut in_require = false;
    for line in text.lines() {
        let line = line.split("//").next().unwrap_or("").trim();
        if in_require {
            if line == ")" {
                in_require = false;
            } else if let Some((module, version)) = line.split_once(char::is_whitespace) {
                parsed
                    .require
                    .insert(module.to_string(), version.trim().to_string());
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("module ") {
            parsed.module = rest.trim().trim_matches('"').to_string();
        } else if let Some(rest) = line.strip_prefix("go ") {
            parsed.go = Some(rest.trim().to_string());
        } else if line == "require (" {
            in_require = true;
        } else if let Some(rest) = line.strip_prefix("require ")
            && let Some((module, version)) = rest.trim().split_once(char::is_whitespace)
        {
            parsed
                .require
                .insert(module.to_string(), version.trim().to_string());
        }
    }
    parsed
}

pub fn read_go_packages(walked: &Walk) -> Vec<Package> {
    walked
        .files
        .iter()
        .filter(|f| f.path == "go.mod" || f.path.ends_with("/go.mod"))
        .filter_map(|f| {
            let text = std::fs::read_to_string(&f.abs).ok()?;
            let parsed = parse_go_mod(&text);
            Some(Package {
                root: parent(&f.path),
                name: (!parsed.module.is_empty()).then_some(parsed.module),
                package_manager: "go",
                module_type: "go",
                typescript: false,
                node_engine: None,
                scripts: BTreeMap::new(),
                dependencies: parsed.require,
                dev_dependencies: BTreeMap::new(),
                workspaces: false,
                language: "go",
                python_requires: None,
                go_version: parsed.go,
                dotnet_version: None,
            })
        })
        .collect()
}

/// `go mod download`, `go build ./...` (every package compiles: a step's build), `go test ./...`,
/// and `go run` on the main package: the module's root, else the only `cmd/<name>`.
pub fn go_commands(walked: &Walk, package: &Package) -> Commands {
    let prefix = if package.root == "." {
        String::new()
    } else {
        format!("{}/", package.root)
    };
    let mains: Vec<String> = walked
        .files
        .iter()
        .filter(|f| {
            f.path.starts_with(&prefix) && f.path.ends_with(".go") && !f.path.ends_with("_test.go")
        })
        .filter(|f| {
            std::fs::read_to_string(&f.abs).is_ok_and(|code| {
                code.lines().any(|l| l.trim() == "package main") && code.contains("func main()")
            })
        })
        .map(|f| parent(&f.path[prefix.len()..]))
        .collect();
    let run = if mains.iter().any(|d| d == ".") {
        Some("go run .".to_string())
    } else {
        match mains.as_slice() {
            [only] => Some(format!("go run ./{only}")),
            _ => None,
        }
    };
    Commands {
        root: package.root.clone(),
        install: Some("go mod download".into()),
        build: Some("go build ./...".into()),
        test: Some("go test ./...".into()),
        run,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_mod_lines() {
        let parsed = parse_go_mod(
            "module example.com/shop // the module\n\ngo 1.26\n\nrequire github.com/gin-gonic/gin v1.11.0\n\nrequire (\n\tgolang.org/x/text v0.21.0 // indirect\n\tgithub.com/google/uuid v1.6.0\n)\n",
        );
        assert_eq!(parsed.module, "example.com/shop");
        assert_eq!(parsed.go.as_deref(), Some("1.26"));
        assert_eq!(
            parsed.require.keys().collect::<Vec<_>>(),
            [
                "github.com/gin-gonic/gin",
                "github.com/google/uuid",
                "golang.org/x/text"
            ]
        );
    }
}
