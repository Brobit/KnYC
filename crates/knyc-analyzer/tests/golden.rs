//! Scans the golden repos (fixtures/golden) and checks what the pipeline relies on.

use knyc_analyzer::scan::{ScanOptions, scan};
use std::path::PathBuf;

fn golden(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/golden")
        .join(name)
}

const NO_TOOLCHAINS: ScanOptions = ScanOptions {
    detect_toolchains: false,
};

#[test]
fn every_golden_repo_is_an_express_typescript_project() {
    for name in ["express-notes", "express-shop", "express-no-tests"] {
        let s = scan(&golden(name), NO_TOOLCHAINS).unwrap();
        assert_eq!(s.languages[0].id, "typescript", "{name}");
        assert_eq!(s.frameworks.len(), 1, "{name}");
        assert_eq!(s.frameworks[0].profile_id, "express", "{name}");
        let commands = &s.commands[0];
        assert_eq!(commands.install.as_deref(), Some("npm ci"), "{name}");
        assert_eq!(commands.build.as_deref(), Some("npm run build"), "{name}");
        assert_eq!(commands.run.as_deref(), Some("npm run start"), "{name}");
        assert!(s.secret_lines.is_empty(), "{name}");
        // Sources only: no node_modules or dist content, even when installed and built locally.
        assert!(
            s.files.iter().all(|f| f.path.starts_with("src/")
                || f.path.starts_with("tests/")
                || !f.path.contains('/')),
            "{name}"
        );
    }
}

#[test]
fn tests_are_detected_only_where_they_exist() {
    let with_tests = scan(&golden("express-shop"), NO_TOOLCHAINS).unwrap();
    assert_eq!(with_tests.test_runners[0].runner, "vitest");
    assert_eq!(with_tests.commands[0].test.as_deref(), Some("npm run test"));

    let without = scan(&golden("express-no-tests"), NO_TOOLCHAINS).unwrap();
    assert!(without.test_runners.is_empty());
    assert_eq!(without.commands[0].test, None);
}

#[test]
fn lockfile_is_kept_for_builds_but_not_sent_to_the_ai() {
    let s = scan(&golden("express-notes"), NO_TOOLCHAINS).unwrap();
    let lock = s
        .files
        .iter()
        .find(|f| f.path == "package-lock.json")
        .unwrap();
    assert!(lock.not_for_ai.is_some());
}

#[test]
fn express_notes_layers_match_its_readme() {
    let g = knyc_analyzer::graph::build(&golden("express-notes")).unwrap();
    assert_eq!(
        g.layers,
        vec![
            vec!["src/config.ts", "src/errors.ts", "src/notes/note.ts"],
            vec!["src/notes/notes.store.ts", "src/notes/notes.validation.ts"],
            vec!["src/notes/notes.routes.ts"],
            vec!["src/app.ts"],
            vec!["src/server.ts"],
        ]
    );
    assert!(g.symbol_edges.contains(&(
        "src/notes/notes.routes.ts#notesRouter".into(),
        "src/notes/notes.validation.ts#parseNoteInput".into()
    )));
}

#[test]
fn every_golden_repo_has_a_clean_graph_ending_at_the_server() {
    for name in ["express-notes", "express-shop", "express-no-tests"] {
        let g = knyc_analyzer::graph::build(&golden(name)).unwrap();
        assert!(g.cycles.is_empty(), "{name}");
        assert!(g.unresolved.is_empty(), "{name}");
        assert!(g.files.iter().all(|f| !f.parse_errors), "{name}");
        let n = g.layers.len();
        assert_eq!(g.layers[n - 1], vec!["src/server.ts"], "{name}");
        assert_eq!(g.layers[n - 2], vec!["src/app.ts"], "{name}");
        assert!(g.external.contains_key("express"), "{name}");
    }
}

#[test]
fn method_calls_through_injected_services_are_dependencies() {
    let g = knyc_analyzer::graph::build(&golden("express-shop")).unwrap();
    let has = |from: &str, to: &str| g.symbol_edges.contains(&(from.to_string(), to.to_string()));
    // this.products.reserveStock(lines) inside checkout
    assert!(has(
        "src/orders/orders.service.ts#OrdersService.checkout",
        "src/products/products.service.ts#ProductsService.reserveStock"
    ));
    // this.getForUser(…) inside changeStatus: a call to a method of the same class
    assert!(has(
        "src/orders/orders.service.ts#OrdersService.changeStatus",
        "src/orders/orders.service.ts#OrdersService.getForUser"
    ));
    // No made-up edges for names that aren't methods of a known class.
    assert!(!g.symbol_edges.iter().any(|(_, to)| to.ends_with(".json")));
}

#[test]
fn aspnet_notes_has_its_ef_core_database_in_the_graph() {
    let s = scan(&golden("aspnet-notes"), NO_TOOLCHAINS).unwrap();
    let frameworks: Vec<_> = s
        .frameworks
        .iter()
        .map(|f| (f.profile_id, f.version.clone(), f.root.as_str()))
        .collect();
    assert_eq!(
        frameworks,
        vec![
            ("aspnetcore", Some("10.0".to_string()), "src/Notes.Api"),
            ("efcore", Some("10.0.16".to_string()), "src/Notes.Api"),
        ]
    );
    assert_eq!(
        s.commands[0].run.as_deref(),
        Some("dotnet run --no-launch-profile --project src/Notes.Api/Notes.Api.csproj")
    );

    let g = knyc_analyzer::graph::build(&golden("aspnet-notes")).unwrap();
    assert!(g.unresolved.is_empty() && g.files.iter().all(|f| !f.parse_errors));
    let api = |p: &str| format!("src/Notes.Api/{p}");
    let tables = |p: &str| {
        let file = g.files.iter().find(|f| f.path == api(p)).unwrap();
        file.tables.clone().into_iter().collect::<Vec<_>>()
    };
    // The DbSet names the entity's table; migrations, designers and the snapshot touch it.
    assert_eq!(
        tables("Data/NoteRecord.cs"),
        vec![("notes".into(), "NoteRecord".into())]
    );
    assert_eq!(
        tables("Migrations/20261218124843_AddNoteTags.cs"),
        vec![("notes".into(), String::new())]
    );
    let edge = |from: &str, to: &str| {
        g.edges
            .iter()
            .any(|e| e.from == api(from) && e.to == api(to))
    };
    let initial = "Migrations/20261218124818_Initial.cs";
    let tags = "Migrations/20261218124843_AddNoteTags.cs";
    let snapshot = "Migrations/NotesDbContextModelSnapshot.cs";
    // A migration and its designer are one partial class: taught together.
    assert!(edge(
        initial,
        "Migrations/20261218124818_Initial.Designer.cs"
    ));
    assert!(edge(
        "Migrations/20261218124818_Initial.Designer.cs",
        initial
    ));
    assert_eq!(g.cycles.len(), 2);
    // Migrations in order, the snapshot last; the code using the entity waits for it.
    assert!(edge(tags, initial) && edge(snapshot, tags));
    assert!(edge(initial, "Data/NoteRecord.cs"));
    assert!(edge("Data/EfNoteStore.cs", snapshot));
    // The DbContext holds the schema: it doesn't wait for the migrations.
    assert!(
        !g.edges
            .iter()
            .any(|e| e.from == api("Data/NotesDbContext.cs") && e.to.contains("Migrations/"))
    );
    assert_eq!(g.layers.last().unwrap(), &vec![api("Program.cs")]);
}
