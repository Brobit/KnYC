//! Reads Jest / Vitest JSON reports (Vitest's `json` reporter uses Jest's format), pytest's
//! JUnit XML reports (#128), `go test -json` streams (#132, `gotest.rs`) and `dotnet test` TRX
//! reports (#134, `trx.rs`) into a small,
//! stable shape with what a learner (and the AI explaining a failure) needs: which test, where,
//! expected vs received.

use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::sync::LazyLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TestStatus {
    Pass,
    Fail,
    Skip,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    /// First line of the assertion error, without the "AssertionError:" prefix.
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual: Option<String>,
    /// Test file location of the failing assertion, relative to the project.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestCase {
    /// Test file, relative to the project.
    pub file: String,
    /// Describe blocks + title: "/notes returns 400 with details for invalid input".
    pub name: String,
    pub status: TestStatus,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<Failure>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestReport {
    pub success: bool,
    pub passed: usize,
    pub failed: usize,
    pub skipped: usize,
    pub tests: Vec<TestCase>,
}

/// Normalizes a path from a report ("C:\\x\\y", "file:///C:/x/y") and makes it relative to
/// `root` when it is inside it.
fn relative(path: &str, root: &str) -> String {
    let path = path.trim_start_matches("file://").replace('\\', "/");
    let path = path.trim_start_matches('/');
    let root = root.replace('\\', "/");
    let root = root.trim_start_matches('/').trim_end_matches('/');
    match path.strip_prefix(root) {
        Some(rest) if !root.is_empty() => rest.trim_start_matches('/').to_string(),
        _ => path.to_string(),
    }
}

static CHAI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^expected (?<actual>.+?) to (?:not )?(?:be|equal|eql|deeply equal|strictly equal|include|contain|match|have length|have property|be above|be below|be at least|be at most) (?<expected>.+?)(?: // .*)?$",
    )
    .expect("valid regex")
});
static JEST_EXPECTED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*Expected[^:]*:\s*(.+)$").expect("valid regex"));
static JEST_RECEIVED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*Received[^:]*:\s*(.+)$").expect("valid regex"));
static STACK_LOCATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\(?((?:file:/+)?[^\s()]+?):(\d+):\d+\)?\s*$").expect("valid regex")
});
static ANSI: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*m").expect("valid regex"));

pub fn parse_failure(raw: &str, root: &str) -> Failure {
    let raw = ANSI.replace_all(raw, "");
    let first = raw
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim();
    let message = first
        .trim_start_matches("AssertionError: ")
        .trim_start_matches("Error: ")
        .to_string();

    let (mut expected, mut actual) = (None, None);
    if let Some(c) = CHAI.captures(&message) {
        expected = Some(c["expected"].to_string());
        actual = Some(c["actual"].to_string());
    } else {
        expected = JEST_EXPECTED
            .captures(&raw)
            .map(|c| c[1].trim().to_string())
            .or(expected);
        actual = JEST_RECEIVED
            .captures(&raw)
            .map(|c| c[1].trim().to_string())
            .or(actual);
    }

    // First stack frame in the project's own code (not node_modules, not Node internals).
    let location = raw
        .lines()
        .filter(|l| l.trim_start().starts_with("at "))
        .filter_map(|l| STACK_LOCATION.captures(l.trim()))
        .map(|c| (relative(&c[1], root), c[2].parse::<u32>().ok()))
        .find(|(file, _)| !file.contains("node_modules") && !file.starts_with("node:"));

    Failure {
        message,
        expected,
        actual,
        file: location.as_ref().map(|(f, _)| f.clone()),
        line: location.and_then(|(_, l)| l),
    }
}

/// Parses a Jest or Vitest JSON report, a JUnit XML one (pytest), `go test -json`'s events or a
/// TRX report (dotnet test).
/// `root` is the project folder the tests ran in.
pub fn parse_report(json: &str, root: &str) -> anyhow::Result<TestReport> {
    if crate::trx::is_trx(json) {
        return crate::trx::parse_trx(json, root);
    }
    if json.trim_start().starts_with('<') {
        return parse_junit(json, root);
    }
    if crate::gotest::is_go_json(json) {
        return crate::gotest::parse_go_json(json, root);
    }
    let value: Value = serde_json::from_str(json)?;
    let mut tests = Vec::new();
    for suite in value["testResults"].as_array().into_iter().flatten() {
        let file = relative(suite["name"].as_str().unwrap_or(""), root);
        for t in suite["assertionResults"].as_array().into_iter().flatten() {
            let status = match t["status"].as_str() {
                Some("passed") => TestStatus::Pass,
                Some("failed") => TestStatus::Fail,
                _ => TestStatus::Skip,
            };
            let name = t["fullName"]
                .as_str()
                .or_else(|| t["title"].as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let failure = (status == TestStatus::Fail).then(|| {
                let raw = t["failureMessages"][0].as_str().unwrap_or("");
                parse_failure(raw, root)
            });
            tests.push(TestCase {
                file: file.clone(),
                name,
                status,
                duration_ms: t["duration"].as_f64().unwrap_or(0.0).round() as u64,
                failure,
            });
        }
        // A file that fails to load has no assertion results, only a message.
        let message = suite["message"].as_str().unwrap_or("").trim();
        if suite["status"].as_str() == Some("failed") && !message.is_empty() {
            tests.push(TestCase {
                file: file.clone(),
                name: format!("{file} (could not run)"),
                status: TestStatus::Fail,
                duration_ms: 0,
                failure: Some(parse_failure(message, root)),
            });
        }
    }
    Ok(summarize(tests))
}

fn summarize(tests: Vec<TestCase>) -> TestReport {
    let count = |s| tests.iter().filter(|t| t.status == s).count();
    TestReport {
        success: count(TestStatus::Fail) == 0,
        passed: count(TestStatus::Pass),
        failed: count(TestStatus::Fail),
        skipped: count(TestStatus::Skip),
        tests,
    }
}

static TESTCASE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)<testcase\b([^>]*?)(?:/>|>(.*?)</testcase>)").expect("valid regex")
});
static ATTRIBUTE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"([\w:-]+)="([^"]*)""#).expect("valid regex"));
static OUTCOME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)<(failure|error|skipped)\b([^>]*?)(?:/>|>(.*?)</(?:failure|error|skipped)>)")
        .expect("valid regex")
});
/// pytest's traceback line of a frame: "tests/test_api.py:23: AssertionError".
static PY_LOCATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^([^\s:][^:\n]*\.py):(\d+):").expect("valid regex"));
/// "assert 200 == 201": the left side is what the code gave, the right what the test expects.
static PY_ASSERT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:AssertionError: )?assert (.+?) (==|!=|in|not in|is|is not) (.+?)$")
        .expect("valid regex")
});

fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|&e| e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "lt" => Some('<'),
            "gt" => Some('>'),
            "amp" => Some('&'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => entity
                .strip_prefix("#x")
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn attributes(text: &str) -> std::collections::HashMap<String, String> {
    ATTRIBUTE
        .captures_iter(text)
        .map(|c| (c[1].to_string(), unescape(&c[2])))
        .collect()
}

/// A pytest failure: its first message line, `assert`'s two sides, and the deepest frame in the
/// project's own code (not a virtual environment).
fn parse_py_failure(message: &str, text: &str, root: &str) -> Failure {
    let first_e = text
        .lines()
        .filter_map(|l| l.strip_prefix('E'))
        .map(str::trim)
        .find(|l| !l.is_empty());
    let first = message.lines().map(str::trim).find(|l| !l.is_empty());
    // "collection failure", "failed on setup with …": the E line says what really happened.
    let generic = first.is_none_or(|m| m == "collection failure" || m.starts_with("failed on "));
    let message = (if generic { first_e.or(first) } else { first })
        .unwrap_or("")
        .to_string();
    let (expected, actual) = match PY_ASSERT.captures(&message) {
        Some(c) if &c[2] == "==" => (Some(c[3].to_string()), Some(c[1].to_string())),
        _ => (None, None),
    };
    let location = PY_LOCATION
        .captures_iter(text)
        .map(|c| (relative(&c[1], root), c[2].parse::<u32>().ok()))
        .filter(|(file, _)| {
            !file.contains("site-packages") && !file.starts_with(".venv/") && !file.starts_with('/')
        })
        .last();
    Failure {
        message,
        expected,
        actual,
        file: location.as_ref().map(|(f, _)| f.clone()),
        line: location.and_then(|(_, l)| l),
    }
}

/// Parses a JUnit XML report as pytest writes it with `-o junit_family=xunit1` (#128), which gives
/// each test its file. A test is named "Class › test" (or "test"), so its key is
/// "file › Class › test". A file that can't be collected is "file (could not run)".
pub fn parse_junit(xml: &str, root: &str) -> anyhow::Result<TestReport> {
    if !xml.contains("<testsuite") {
        anyhow::bail!("not a JUnit report");
    }
    let mut tests = Vec::new();
    for case in TESTCASE.captures_iter(xml) {
        let attrs = attributes(&case[1]);
        let body = case.get(2).map_or("", |m| m.as_str());
        let classname = attrs.get("classname").cloned().unwrap_or_default();
        let title = attrs.get("name").cloned().unwrap_or_default();
        let file = attrs
            .get("file")
            .map(|f| relative(f, root))
            .unwrap_or_else(|| format!("{}.py", classname.replace('.', "/")));
        let module = file.trim_end_matches(".py").replace('/', ".");
        let class = classname
            .strip_prefix(&module)
            .map(|c| c.trim_start_matches('.'))
            .unwrap_or("");
        let outcome = OUTCOME.captures(body);
        let kind = outcome.as_ref().map(|o| o[1].to_string());
        let status = match kind.as_deref() {
            None => TestStatus::Pass,
            Some("skipped") => TestStatus::Skip,
            _ => TestStatus::Fail,
        };
        let failure = outcome
            .as_ref()
            .filter(|_| status == TestStatus::Fail)
            .map(|o| {
                let message = attributes(&o[2])
                    .get("message")
                    .cloned()
                    .unwrap_or_default();
                let text = unescape(o.get(3).map_or("", |m| m.as_str()));
                parse_py_failure(&message, &text, root)
            });
        // A collection error: the module itself failed to import.
        let collection = classname.is_empty() && kind.as_deref() == Some("error");
        let (file, name) = if collection {
            let file = attrs
                .get("file")
                .map(|f| relative(f, root))
                .unwrap_or_else(|| format!("{}.py", title.replace('.', "/")));
            (file.clone(), format!("{file} (could not run)"))
        } else if class.is_empty() {
            (file, title)
        } else {
            (file, format!("{} › {title}", class.replace('.', " › ")))
        };
        tests.push(TestCase {
            file,
            name,
            status,
            duration_ms: attrs
                .get("time")
                .and_then(|t| t.parse::<f64>().ok())
                .map_or(0, |t| (t * 1000.0).round() as u64),
            failure,
        });
    }
    Ok(summarize(tests))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_vitest_report_with_two_failures() {
        // Generated from express-notes with two bugs added (201 → 200, a changed error message).
        let json = include_str!("../tests/fixtures/vitest-report.json");
        let r = parse_report(json, "/project").unwrap();
        assert!(!r.success);
        assert_eq!((r.passed, r.failed, r.skipped), (10, 2, 0));

        let failing: Vec<_> = r
            .tests
            .iter()
            .filter(|t| t.status == TestStatus::Fail)
            .collect();
        assert_eq!(failing[0].file, "tests/notes.api.test.ts");
        assert_eq!(
            failing[0].name,
            "/notes creates, reads, lists, updates and deletes a note"
        );
        assert_eq!(
            failing[0].failure,
            Some(Failure {
                message: "expected 200 to be 201 // Object.is equality".into(),
                expected: Some("201".into()),
                actual: Some("200".into()),
                file: Some("tests/notes.api.test.ts".into()),
                line: Some(23),
            })
        );
        let second = failing[1].failure.as_ref().unwrap();
        assert_eq!(second.expected.as_deref(), Some("'title is required'"));
        assert_eq!(second.actual.as_deref(), Some("[ 'title missing' ]"));
        // node_modules frames are skipped to find the test's own line.
        assert_eq!(
            (second.file.as_deref(), second.line),
            (Some("tests/notes.api.test.ts"), Some(42))
        );
    }

    #[test]
    fn jest_style_messages_and_windows_paths() {
        let raw = "Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: 401\nReceived: 200\n    at Object.<anonymous> (C:\\work\\api\\tests\\auth.test.ts:12:34)\n    at node:internal/process/task_queues:95:5";
        let f = parse_failure(raw, "C:\\work\\api");
        assert_eq!(f.expected.as_deref(), Some("401"));
        assert_eq!(f.actual.as_deref(), Some("200"));
        assert_eq!(f.file.as_deref(), Some("tests/auth.test.ts"));
        assert_eq!(f.line, Some(12));
    }

    #[test]
    fn pytest_junit_report() {
        // pytest 9.2 with `-o junit_family=xunit1`, run on fastapi-notes with a bug and a broken file.
        let xml = include_str!("../tests/fixtures/pytest-report.xml");
        let r = parse_report(xml, "/work").unwrap();
        assert!(!r.success);
        let names: Vec<_> = r
            .tests
            .iter()
            .map(|t| format!("{} › {}", t.file, t.name))
            .collect();
        assert!(
            names.contains(&"tests/test_store.py › test_adds_lists_and_filters_notes".to_string())
        );
        assert!(names.contains(&"tests/test_classes.py › TestNotes › test_create".to_string()));
        assert!(
            names.contains(
                &"tests/test_broken.py › tests/test_broken.py (could not run)".to_string()
            )
        );
        let failing = r
            .tests
            .iter()
            .find(|t| t.name == "test_creates_reads_updates_and_deletes_a_note")
            .unwrap();
        let failure = failing.failure.as_ref().unwrap();
        assert_eq!(failure.message, "assert 200 == 201");
        assert_eq!(
            (failure.file.as_deref(), failure.line),
            (Some("tests/test_api.py"), Some(7))
        );
        assert_eq!(
            (failure.actual.as_deref(), failure.expected.as_deref()),
            (Some("200"), Some("201"))
        );
        assert!(r.tests.iter().any(|t| t.status == TestStatus::Skip));
        assert_eq!((r.passed, r.failed, r.skipped), (8, 3, 1));
        // A test file that fails to load points at its own line, not at importlib's.
        let broken = r
            .tests
            .iter()
            .find(|t| t.file == "tests/test_broken.py")
            .unwrap();
        let broken = broken.failure.as_ref().unwrap();
        assert_eq!(broken.line, Some(1));
        assert!(
            broken
                .message
                .starts_with("ImportError: cannot import name 'not_written_yet'")
        );
    }

    #[test]
    fn xml_entities() {
        assert_eq!(
            unescape("a &lt;b&gt; &amp; &quot;c&quot; &#10;&#x41; & d"),
            "a <b> & \"c\" \nA & d"
        );
    }

    #[test]
    fn suite_that_cannot_load() {
        let json = r#"{"testResults":[{"name":"/p/tests/a.test.ts","status":"failed","message":"Error: Cannot find module '../src/app.js'","assertionResults":[]}]}"#;
        let r = parse_report(json, "/p").unwrap();
        assert!(!r.success);
        assert_eq!(r.tests[0].name, "tests/a.test.ts (could not run)");
        assert_eq!(
            r.tests[0].failure.as_ref().unwrap().message,
            "Cannot find module '../src/app.js'"
        );
    }
}
