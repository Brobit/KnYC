//! Reads `go test -json` output (#132): one JSON event per line, by package and test. A test is
//! known by its file and its top-level name (subtests fold into it); the file is found by looking
//! for `func TestName(` in the package folder's `_test.go` files, the folder from the import path
//! and the module path in `go.mod`. A package whose tests can't be built is "<folder> (could not
//! run)", with the compiler's first error.

use crate::report::{Failure, TestCase, TestReport, TestStatus};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// A `go test -json` stream: its first event has an "Action".
pub fn is_go_json(text: &str) -> bool {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .is_some_and(|l| l.starts_with('{') && l.contains("\"Action\""))
}

#[derive(Default)]
struct Test {
    status: Option<TestStatus>,
    elapsed: f64,
    output: Vec<String>,
}

#[derive(Default)]
struct Package {
    /// Top-level test name → what happened, in order of appearance.
    tests: Vec<(String, Test)>,
    failed: bool,
    failed_build: Option<String>,
    output: Vec<String>,
}

pub fn parse_go_json(text: &str, root: &str) -> anyhow::Result<TestReport> {
    let mut packages: BTreeMap<String, Package> = BTreeMap::new();
    let mut builds: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for line in text.lines().map(str::trim).filter(|l| l.starts_with('{')) {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let action = event["Action"].as_str().unwrap_or("");
        let output = event["Output"].as_str().unwrap_or("");
        if action == "build-output" {
            let path = event["ImportPath"].as_str().unwrap_or("").to_string();
            builds.entry(path).or_default().push(output.to_string());
            continue;
        }
        let Some(name) = event["Package"].as_str() else {
            continue;
        };
        let package = packages.entry(name.to_string()).or_default();
        let Some(test) = event["Test"].as_str() else {
            match action {
                "fail" => {
                    package.failed = true;
                    package.failed_build = event["FailedBuild"].as_str().map(str::to_string);
                }
                "output" => package.output.push(output.to_string()),
                _ => {}
            }
            continue;
        };
        let top = test.split('/').next().unwrap_or(test).to_string();
        let index = match package.tests.iter().position(|(n, _)| *n == top) {
            Some(i) => i,
            None => {
                package.tests.push((top.clone(), Test::default()));
                package.tests.len() - 1
            }
        };
        let entry = &mut package.tests[index].1;
        match action {
            "output" => entry.output.push(output.to_string()),
            // A subtest's result only counts when it fails; the top-level test's is the result.
            "pass" | "fail" | "skip" if test == top || action == "fail" => {
                let status = match action {
                    "pass" => TestStatus::Pass,
                    "fail" => TestStatus::Fail,
                    _ => TestStatus::Skip,
                };
                if test == top {
                    entry.elapsed = event["Elapsed"].as_f64().unwrap_or(0.0);
                    entry.status = Some(status);
                } else {
                    entry.status = Some(TestStatus::Fail);
                }
            }
            _ => {}
        }
    }

    let root_dir = Path::new(root);
    let module = std::fs::read_to_string(root_dir.join("go.mod"))
        .ok()
        .and_then(|m| {
            m.lines().find_map(|l| {
                l.trim()
                    .strip_prefix("module ")
                    .map(|m| m.trim().to_string())
            })
        });
    let folder = |import_path: &str| -> String {
        let path = import_path.split(' ').next().unwrap_or(import_path);
        match module.as_deref() {
            Some(m) if path == m => ".".into(),
            Some(m) => path
                .strip_prefix(m)
                .map(|rest| rest.trim_start_matches('/').to_string())
                .unwrap_or_else(|| path.to_string()),
            None => path.to_string(),
        }
    };

    let mut tests = Vec::new();
    for (name, package) in &packages {
        let dir = folder(name);
        let sources = test_sources(&root_dir.join(&dir));
        let in_dir = |file: &str| {
            if dir == "." {
                file.to_string()
            } else {
                format!("{dir}/{file}")
            }
        };
        for (test, result) in &package.tests {
            let file = sources
                .iter()
                .find(|(_, code)| code.contains(&format!("func {test}(")))
                .map(|(file, _)| in_dir(file))
                .unwrap_or_else(|| in_dir("*_test.go"));
            // A test that started but never ended: the package panicked or timed out.
            let status = result.status.unwrap_or(TestStatus::Fail);
            tests.push(TestCase {
                failure: (status == TestStatus::Fail).then(|| test_failure(&result.output, &dir)),
                file,
                name: test.clone(),
                status,
                duration_ms: (result.elapsed * 1000.0).round() as u64,
            });
        }
        let ran = package.tests.iter().any(|(_, t)| t.status.is_some());
        if package.failed && !ran {
            let lines = match &package.failed_build {
                Some(build) => builds.get(build).cloned().unwrap_or_default(),
                None => package.output.clone(),
            };
            tests.push(TestCase {
                file: dir.clone(),
                name: format!("{dir} (could not run)"),
                status: TestStatus::Fail,
                duration_ms: 0,
                failure: Some(build_failure(&lines)),
            });
        }
    }
    let count = |s| tests.iter().filter(|t| t.status == s).count();
    Ok(TestReport {
        success: count(TestStatus::Fail) == 0,
        passed: count(TestStatus::Pass),
        failed: count(TestStatus::Fail),
        skipped: count(TestStatus::Skip),
        tests,
    })
}

/// The `_test.go` files of a package folder: name → code.
fn test_sources(dir: &Path) -> Vec<(String, String)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<_> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with("_test.go"))
        .filter_map(|n| Some((n.clone(), std::fs::read_to_string(dir.join(&n)).ok()?)))
        .collect();
    files.sort();
    files
}

/// "    store_test.go:23: got 1, want 2" → where, and what it says.
fn location(line: &str) -> Option<(String, u32, String)> {
    let line = line.trim();
    let (file, rest) = line.split_once(".go:")?;
    let (number, message) = rest.split_once(':')?;
    let number = number.parse().ok()?;
    // build output has a column too: "x.go:9:20: undefined: y".
    let message = match message.split_once(':') {
        Some((column, m)) if column.trim().parse::<u32>().is_ok() => m,
        _ => message,
    };
    Some((format!("{file}.go"), number, message.trim().to_string()))
}

/// What a failing test printed: its first `file.go:line: message` line, else its first line that
/// isn't the runner's own (=== RUN, --- FAIL).
fn test_failure(output: &[String], dir: &str) -> Failure {
    let lines: Vec<&str> = output
        .iter()
        .flat_map(|o| o.lines())
        .filter(|l| {
            let t = l.trim_start();
            !t.is_empty()
                && !t.starts_with("=== ")
                && !t.starts_with("--- ")
                && !matches!(t, "FAIL" | "PASS")
        })
        .collect();
    let located = lines.iter().find_map(|l| location(l));
    let message = located
        .as_ref()
        .map(|(_, _, m)| m.clone())
        .or_else(|| lines.first().map(|l| l.trim().to_string()))
        .unwrap_or_default();
    let (expected, actual) = got_want(&message);
    Failure {
        message,
        expected,
        actual,
        file: located.as_ref().map(|(f, _, _)| {
            if dir == "." || f.contains('/') {
                f.clone()
            } else {
                format!("{dir}/{f}")
            }
        }),
        line: located.map(|(_, l, _)| l),
    }
}

/// Go's habit: "got 1, want 2".
fn got_want(message: &str) -> (Option<String>, Option<String>) {
    let lower = message.to_lowercase();
    let (Some(got), Some(want)) = (lower.find("got "), lower.find("want ")) else {
        return (None, None);
    };
    let piece = |start: usize, end: usize| {
        message[start..end]
            .trim()
            .trim_end_matches([',', ';'])
            .trim()
            .to_string()
    };
    if got < want {
        (
            Some(piece(want + 5, message.len())),
            Some(piece(got + 4, want)),
        )
    } else {
        (
            Some(piece(want + 5, got)),
            Some(piece(got + 4, message.len())),
        )
    }
}

/// The compiler's first error ("internal/notes/note.go:43:18: undefined: x"); paths are relative
/// to where `go test` ran.
fn build_failure(lines: &[String]) -> Failure {
    let errors: Vec<&str> = lines
        .iter()
        .flat_map(|l| l.lines())
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .collect();
    match errors.iter().find_map(|l| location(l)) {
        Some((file, line, message)) => Failure {
            message,
            expected: None,
            actual: None,
            file: Some(file),
            line: Some(line),
        },
        None => Failure {
            message: errors
                .first()
                .map(|l| l.trim().to_string())
                .unwrap_or_else(|| "the package failed".into()),
            expected: None,
            actual: None,
            file: None,
            line: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_test_json_report() {
        // go 1.27 on go-notes, with a wrong expectation in internal/api and a test file in
        // internal/config that doesn't compile.
        let json = include_str!("../tests/fixtures/go-test.json");
        assert!(is_go_json(json));
        let dir = tempfile::tempdir().unwrap();
        let write = |path: &str, code: &str| {
            let full = dir.path().join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, code).unwrap();
        };
        write("go.mod", "module example.com/go-notes\n\ngo 1.26\n");
        write(
            "internal/api/server_test.go",
            "func TestCreateThenGet(t *testing.T) {}\nfunc TestHealth(t *testing.T) {}\n",
        );
        write(
            "internal/notes/store_test.go",
            "func TestCreateThenList(t *testing.T) {}\n",
        );
        let r = parse_go_json(json, &dir.path().to_string_lossy()).unwrap();
        assert!(!r.success);
        let keys: Vec<_> = r
            .tests
            .iter()
            .map(|t| format!("{} › {}", t.file, t.name))
            .collect();
        assert!(keys.contains(&"internal/api/server_test.go › TestHealth".to_string()));
        assert!(keys.contains(&"internal/notes/store_test.go › TestCreateThenList".to_string()));
        assert!(keys.contains(&"internal/config › internal/config (could not run)".to_string()));
        assert_eq!((r.passed, r.failed), (9, 2));
        let failing = r
            .tests
            .iter()
            .find(|t| t.name == "TestCreateThenGet")
            .unwrap();
        assert_eq!(failing.status, TestStatus::Fail);
        let failure = failing.failure.as_ref().unwrap();
        assert!(failure.message.starts_with("got {ID:1 Title:Read"));
        assert_eq!(
            (failure.file.as_deref(), failure.line),
            (Some("internal/api/server_test.go"), Some(44))
        );
        let broken = r
            .tests
            .iter()
            .find(|t| t.name.ends_with("(could not run)"))
            .unwrap();
        let failure = broken.failure.as_ref().unwrap();
        assert_eq!(failure.message, "undefined: undefinedThing");
        assert_eq!(
            (failure.file.as_deref(), failure.line),
            (Some("internal/config/config_test.go"), Some(9))
        );
    }

    #[test]
    fn got_and_want() {
        assert_eq!(
            got_want("count: got 1, want 2"),
            (Some("2".into()), Some("1".into()))
        );
        assert_eq!(got_want("no numbers here"), (None, None));
    }
}
