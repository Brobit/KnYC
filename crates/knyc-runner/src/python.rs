//! Python packages (#127): a package's dependencies live in its `.venv`, whose scripts (`python`,
//! `pip`, `pytest`, `uvicorn`) go first in PATH for every command run in that package, as npm
//! puts `node_modules/.bin` first for its scripts. So project.json's command lines stay the same
//! on every OS and in a container: `python -m venv .venv && pip install …`, `python -m pytest`.

use std::ffi::OsString;
use std::path::Path;

/// A Python package's folder: it has a `pyproject.toml`, a `requirements.txt` or a `.venv`.
pub fn is_package(dir: &Path) -> bool {
    ["pyproject.toml", "requirements.txt"]
        .iter()
        .any(|f| dir.join(f).is_file())
        || dir.join(".venv").is_dir()
}

/// PATH for a command run in `cwd` on this machine: the venv's scripts first (they may not exist
/// yet: the install makes them, and `pip` is looked up after). None outside a Python package.
pub fn local_path(cwd: &Path) -> Option<OsString> {
    if !is_package(cwd) {
        return None;
    }
    let scripts = cwd
        .join(".venv")
        .join(if cfg!(windows) { "Scripts" } else { "bin" });
    let rest = std::env::var_os("PATH").unwrap_or_default();
    std::env::join_paths(std::iter::once(scripts).chain(std::env::split_paths(&rest))).ok()
}

/// The same in a container (Linux, `sh -c`): prefixed to the command line.
pub const CONTAINER_PATH: &str = "PATH=\"$PWD/.venv/bin:$PATH\"; export PATH; ";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_venv_goes_first_in_a_python_package_only() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(local_path(dir.path()), None);
        std::fs::write(dir.path().join("requirements.txt"), "fastapi\n").unwrap();
        let path = local_path(dir.path()).unwrap();
        let first = std::env::split_paths(&path).next().unwrap();
        let scripts = if cfg!(windows) { "Scripts" } else { "bin" };
        assert_eq!(first, dir.path().join(".venv").join(scripts));
    }
}
