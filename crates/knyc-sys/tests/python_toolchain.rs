//! The Python toolchain (#127), end to end on the `fastapi-notes` golden repo: the scan's install,
//! build and test commands run as KnYC runs them, on the machine (skipped without Python) and in
//! Docker (ignored: `cargo test -p knyc-sys --test python_toolchain -- --ignored`).

use knyc_analyzer::scan::{ScanOptions, installed_version, scan};
use knyc_runner::container::Container;
use knyc_runner::run::{RunSpec, run};
use std::path::{Path, PathBuf};
use std::time::Duration;

fn golden() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/fastapi-notes")
}

/// A copy of the golden repo, without what a previous run left (a venv, caches).
fn copy(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if [".venv", "__pycache__", ".pytest_cache"].contains(&name.as_ref())
            || name.ends_with(".egg-info")
        {
            continue;
        }
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(&*name));
        } else {
            std::fs::copy(entry.path(), to.join(&*name)).unwrap();
        }
    }
}

fn check(dir: &Path, container: Option<Container>) {
    let scanned = scan(
        dir,
        ScanOptions {
            detect_toolchains: false,
        },
    )
    .unwrap();
    let commands = &scanned.commands[0];
    let step = |command: &str, minutes: u64| {
        let mut spec = RunSpec::new(command, dir);
        spec.timeout = Duration::from_secs(minutes * 60);
        spec.container = container.clone();
        let result = run(&spec).unwrap();
        (
            result.exit_code == Some(0),
            format!("{command}\n{}\n{}", result.stdout, result.stderr),
        )
    };

    let (ok, output) = step(commands.install.as_deref().unwrap(), 10);
    assert!(ok, "install: {output}");
    let build = commands.build.as_deref().unwrap();
    let (ok, output) = step(build, 2);
    assert!(ok, "build: {output}");
    assert!(
        !dir.join("app/__pycache__").exists(),
        "the build writes no .pyc"
    );

    // An import of something not written yet fails the build, as a step before its dependency.
    let routes = dir.join("app/routes/notes.py");
    let original = std::fs::read_to_string(&routes).unwrap();
    std::fs::write(
        &routes,
        format!("from ..store import not_written_yet\n{original}"),
    )
    .unwrap();
    let (ok, output) = step(build, 2);
    assert!(
        !ok && output.contains("not_written_yet"),
        "a broken import: {output}"
    );
    std::fs::write(&routes, original).unwrap();

    let (ok, output) = step(commands.test.as_deref().unwrap(), 5);
    assert!(ok && output.contains("9 passed"), "pytest: {output}");
}

#[test]
fn installs_builds_and_tests_on_the_machine() {
    // fastapi-notes asks for Python >= 3.12 (its pinned FastAPI needs it).
    let minor = installed_version("python").and_then(|v| {
        let mut parts = v.split('.');
        (parts.next()? == "3").then(|| parts.next()?.parse::<u32>().ok())?
    });
    if minor.is_none_or(|m| m < 12) {
        eprintln!("skipped: needs Python 3.12 or later");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    copy(&golden(), dir.path());
    check(dir.path(), None);
}

#[test]
#[ignore = "needs Docker and python:3.12-slim"]
fn installs_builds_and_tests_in_docker() {
    let dir = tempfile::tempdir().unwrap();
    copy(&golden(), dir.path());
    let container = Container {
        image: "python:3.12-slim".into(),
        mount: dir.path().to_path_buf(),
        network: None,
    };
    knyc_runner::container::prepare(&container);
    check(dir.path(), Some(container.clone()));
    knyc_runner::container::tidy(&container);
    knyc_runner::container::remove_volumes(&container);
}
