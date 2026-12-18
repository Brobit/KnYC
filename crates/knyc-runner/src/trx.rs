//! `dotnet test --logger trx` reports (#134): one `UnitTestResult` per test run, named
//! "Namespace.Class.Method" (a `[Theory]` once per case, with its arguments: the cases fold into
//! one test, failing when one does). Tests are named "Class › Method"; a test's file is the `.cs`
//! file under the test project that declares its class (the report only names the compiled
//! assembly), and a failure's line comes from its stack trace.

use crate::report::{Failure, TestCase, TestReport, TestStatus};
use regex::Regex;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

pub fn is_trx(text: &str) -> bool {
    text.contains("<TestRun") && text.contains("TeamTest")
}

static RESULT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)<UnitTestResult\b([^>]*?)(?:/>|>(.*?)</UnitTestResult>)").expect("valid regex")
});
static ATTRIBUTE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(\w+)="([^"]*)""#).expect("valid regex"));
static MESSAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<Message>(.*?)</Message>").expect("valid regex"));
static STACK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<StackTrace>(.*?)</StackTrace>").expect("valid regex"));
/// "   at Ns.Class.Method() in /src/tests/X.cs:line 17"
static FRAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r" in (.+?\.cs):line (\d+)").expect("valid regex"));
static EXPECTED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*Expected:\s*(.+?)\s*$").expect("valid regex"));
static ACTUAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*Actual:\s*(.+?)\s*$").expect("valid regex"));

fn unescape(text: &str) -> String {
    text.replace("&#xD;", "")
        .replace("&#xA;", "\n")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// "00:00:00.0106486" → 10 ms.
fn duration_ms(value: &str) -> u64 {
    let parts: Vec<f64> = value.split(':').filter_map(|p| p.parse().ok()).collect();
    match parts.as_slice() {
        [h, m, s] => ((h * 3600.0 + m * 60.0 + s) * 1000.0).round() as u64,
        _ => 0,
    }
}

/// "Ns.Sub.Class.Method(x: 1)" → ("Class", "Method").
fn split_name(full: &str) -> (String, String) {
    let base = full.split('(').next().unwrap_or(full);
    let mut parts = base.rsplitn(3, '.');
    let method = parts.next().unwrap_or(base).to_string();
    let class = parts.next().unwrap_or("").to_string();
    (
        class.rsplit('+').next().unwrap_or(&class).to_string(),
        method,
    )
}

#[derive(Default)]
struct Test {
    status: Option<TestStatus>,
    duration_ms: u64,
    failure: Option<Failure>,
}

pub fn parse_trx(text: &str, root: &str) -> anyhow::Result<TestReport> {
    let sources = test_sources(Path::new(root));
    // (class, method) in the order they first appear.
    let mut order: Vec<(String, String)> = Vec::new();
    let mut tests: BTreeMap<(String, String), Test> = BTreeMap::new();
    for result in RESULT.captures_iter(text) {
        let attributes: BTreeMap<&str, String> = ATTRIBUTE
            .captures_iter(&result[1])
            .map(|a| (a.get(1).unwrap().as_str(), unescape(&a[2])))
            .collect();
        let Some(name) = attributes.get("testName") else {
            continue;
        };
        let key = split_name(name);
        let status = match attributes.get("outcome").map(String::as_str) {
            Some("Passed") => TestStatus::Pass,
            Some("NotExecuted" | "Inconclusive") => TestStatus::Skip,
            _ => TestStatus::Fail,
        };
        if !tests.contains_key(&key) {
            order.push(key.clone());
        }
        let test = tests.entry(key.clone()).or_default();
        test.duration_ms += attributes.get("duration").map_or(0, |d| duration_ms(d));
        test.status = Some(match (test.status, status) {
            (Some(TestStatus::Fail), _) | (_, TestStatus::Fail) => TestStatus::Fail,
            (Some(TestStatus::Pass), _) | (_, TestStatus::Pass) => TestStatus::Pass,
            _ => TestStatus::Skip,
        });
        if status == TestStatus::Fail && test.failure.is_none() {
            let body = result.get(2).map_or("", |b| b.as_str());
            test.failure = Some(failure(body, root));
        }
    }

    let file_of = |class: &str| {
        let declaration = Regex::new(&format!(r"\b(?:class|record)\s+{}\b", regex::escape(class)))
            .expect("valid regex");
        sources
            .iter()
            .find(|(_, code)| declaration.is_match(code))
            .map(|(path, _)| path.clone())
    };
    let mut cases = Vec::new();
    for key in order {
        let test = tests.remove(&key).unwrap_or_default();
        let (class, method) = key;
        let mut failure = test.failure;
        let file = file_of(&class)
            .or_else(|| failure.as_ref().and_then(|f| f.file.clone()))
            .unwrap_or_else(|| ".".to_string());
        // The stack trace's path may be another machine's: the same file name is this one.
        let base = |p: &str| p.rsplit('/').next().unwrap_or(p).to_string();
        if let Some(f) = &mut failure
            && f.file.as_deref().is_none_or(|p| base(p) == base(&file))
        {
            f.file = Some(file.clone());
        }
        cases.push(TestCase {
            file,
            name: if class.is_empty() {
                method
            } else {
                format!("{class} › {method}")
            },
            status: test.status.unwrap_or(TestStatus::Skip),
            duration_ms: test.duration_ms,
            failure,
        });
    }
    let count = |s: TestStatus| cases.iter().filter(|c| c.status == s).count();
    Ok(TestReport {
        success: count(TestStatus::Fail) == 0,
        passed: count(TestStatus::Pass),
        failed: count(TestStatus::Fail),
        skipped: count(TestStatus::Skip),
        tests: cases,
    })
}

fn failure(body: &str, root: &str) -> Failure {
    let message = MESSAGE
        .captures(body)
        .map(|m| unescape(&m[1]))
        .unwrap_or_default();
    let stack = STACK
        .captures(body)
        .map(|m| unescape(&m[1]))
        .unwrap_or_default();
    // The first frame in a .cs file of the project: the assertion in the test.
    let location = FRAME.captures(&stack).map(|c| {
        let path = c[1].replace('\\', "/");
        (relative_to(&path, root), c[2].parse().ok())
    });
    Failure {
        message: message.lines().next().unwrap_or("").trim().to_string(),
        expected: EXPECTED.captures(&message).map(|c| c[1].to_string()),
        actual: ACTUAL.captures(&message).map(|c| c[1].to_string()),
        file: location.as_ref().map(|(f, _)| f.clone()),
        line: location.and_then(|(_, l)| l),
    }
}

/// A path from the report made relative to the test project: in Docker mode the report's paths
/// are the container's, so the folder is found by its name ("…/tests/Notes.Api.Tests/X.cs").
fn relative_to(path: &str, root: &str) -> String {
    let root = root.replace('\\', "/");
    let root = root.trim_end_matches('/');
    if let Some(rest) = path.strip_prefix(&format!("{root}/")) {
        return rest.to_string();
    }
    let folder = root.rsplit('/').next().unwrap_or(root);
    match path.find(&format!("/{folder}/")) {
        Some(at) if !folder.is_empty() => path[at + folder.len() + 2..].to_string(),
        _ => path.rsplit('/').next().unwrap_or(path).to_string(),
    }
}

/// The `.cs` files under the test project (not bin/ or obj/), relative to it.
fn test_sources(dir: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if path.is_dir() {
                if !matches!(name.as_str(), "bin" | "obj" | "TestResults") && !name.starts_with('.')
                {
                    stack.push(path);
                }
            } else if name.ends_with(".cs")
                && let Ok(code) = std::fs::read_to_string(&path)
            {
                let relative = path
                    .strip_prefix(dir)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or(name);
                out.push((relative, code));
            }
        }
    }
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotnet_trx_report() {
        let dir = tempfile::tempdir().unwrap();
        for (name, code) in [
            (
                "MemoryNoteStoreTests.cs",
                "public class MemoryNoteStoreTests {}",
            ),
            ("NoteInputTests.cs", "public class NoteInputTests {}"),
            (
                "Api/NotesApiTests.cs",
                "public class NotesApiTests(WebApplicationFactory<Program> f) {}",
            ),
            ("NoteServiceTests.cs", "public class NoteServiceTests {}"),
        ] {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, code).unwrap();
        }
        let root = dir.path().to_string_lossy().into_owned();
        let text = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/dotnet-test.trx"
        ))
        .unwrap();
        assert!(is_trx(&text));
        let report = parse_trx(&text, &root).unwrap();
        // 12 results, the theory's 2 cases are one test.
        assert_eq!((report.passed, report.failed, report.skipped), (9, 2, 0));
        assert!(!report.success);
        let theory = report
            .tests
            .iter()
            .find(|t| t.name == "NoteInputTests › Normalized_refuses_a_bad_title")
            .unwrap();
        assert_eq!(
            (theory.status, theory.file.as_str()),
            (TestStatus::Pass, "NoteInputTests.cs")
        );
        let api = report
            .tests
            .iter()
            .find(|t| t.name == "NotesApiTests › Health_answers_ok")
            .unwrap();
        assert_eq!(api.file, "Api/NotesApiTests.cs");
        let ids = report
            .tests
            .iter()
            .find(|t| t.name == "MemoryNoteStoreTests › Add_gives_ids_from_one")
            .unwrap();
        assert_eq!(ids.status, TestStatus::Fail);
        // The report's paths are another machine's: the file is found by the project's folder.
        assert_eq!(
            ids.failure,
            Some(Failure {
                message: "Assert.Equal() Failure: Values differ".into(),
                expected: Some("3".into()),
                actual: Some("2".into()),
                file: Some("MemoryNoteStoreTests.cs".into()),
                line: Some(17),
            })
        );
        let strings = report
            .tests
            .iter()
            .find(|t| t.name == "NoteInputTests › Normalized_trims_and_cleans_the_tags")
            .unwrap();
        let failure = strings.failure.as_ref().unwrap();
        assert_eq!(
            (
                failure.expected.as_deref(),
                failure.actual.as_deref(),
                failure.line
            ),
            (Some("\"Read!\""), Some("\"Read\""), Some(15))
        );
    }

    #[test]
    fn names_and_paths() {
        assert_eq!(
            split_name("A.B.Outer+Inner.Run(x: \"a.b\")"),
            ("Inner".into(), "Run".into())
        );
        assert_eq!(
            relative_to(
                "/w/tests/Notes.Api.Tests/Api/X.cs",
                "C:/p/tests/Notes.Api.Tests"
            ),
            "Api/X.cs"
        );
        assert_eq!(duration_ms("00:00:01.5"), 1500);
    }
}
