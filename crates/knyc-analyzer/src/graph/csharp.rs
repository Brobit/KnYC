//! C# (#134): namespaces, `using`s and type declarations from tree-sitter-c-sharp. A namespace
//! spans files and a `using` names a namespace, not a file, so the graph links a file to the files
//! that declare the types it uses (see `mod.rs`). Types are units; a class's methods are units of
//! their own ("NoteService.Create"), except those the class must have to compile: `override`s
//! here, and the members of the interfaces it implements (the graph, which sees every file).
//! A file of top-level statements (Program.cs) is one unit. Exported means `public`.

use super::parse::{Import, ParsedFile, Symbol, SymbolKind, symbol_at, text};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::{Node, Parser};

/// Name of the one symbol of a file with top-level statements: the class the compiler makes.
pub const TOP_LEVEL: &str = "Program";

const TYPES: [&str; 7] = [
    "class_declaration",
    "struct_declaration",
    "record_declaration",
    "record_struct_declaration",
    "interface_declaration",
    "enum_declaration",
    "delegate_declaration",
];

pub fn parse_csharp(source: &str) -> anyhow::Result<ParsedFile> {
    let mut parser = Parser::new();
    parser.set_language(&tree_sitter_c_sharp::LANGUAGE.into())?;
    let tree = parser
        .parse(source, None)
        .ok_or_else(|| anyhow::anyhow!("tree-sitter could not parse the file"))?;
    let root = tree.root_node();
    let src = source.as_bytes();
    let mut file = ParsedFile {
        has_errors: root.has_error(),
        ..ParsedFile::default()
    };
    let mut top_level = false;
    let mut cursor = root.walk();
    for node in root.named_children(&mut cursor) {
        match node.kind() {
            "using_directive" => file.imports.extend(using(node, src)),
            "global_statement" => top_level = true,
            _ => {}
        }
    }
    declarations(root, src, None, &mut file);

    if top_level {
        // Top-level statements and the types next to them are one unit (`public partial class
        // Program;` for WebApplicationFactory included).
        let mut uses = BTreeSet::new();
        let mut members = BTreeSet::new();
        collect(root, src, &mut uses, &mut members);
        file.symbols = vec![Symbol {
            outer_members: BTreeSet::new(),
            ..symbol_at(TOP_LEVEL, SymbolKind::Variable, true, root, uses, members)
        }];
        file.bases.clear();
    }
    file.exports = file
        .symbols
        .iter()
        .filter(|s| s.exported && !s.name.contains('.'))
        .map(|s| s.name.clone())
        .collect();
    Ok(file)
}

/// `using A.B;` → "A.B"; `global using A.B;` → names ["global"]; `using X = A.B.C;` → names
/// ["X"]; `using static A.B.C;` → names ["static"].
fn using(node: Node, src: &[u8]) -> Option<Import> {
    let source = text(node, src);
    let alias = node
        .child_by_field_name("name")
        .map(|n| text(n, src).to_string());
    let mut cursor = node.walk();
    let target = node
        .named_children(&mut cursor)
        .filter(|n| matches!(n.kind(), "qualified_name" | "identifier" | "generic_name"))
        .find(|n| alias.is_none() || Some(text(*n, src)) != alias.as_deref())?;
    let names = if source.trim_start().starts_with("global") {
        vec!["global".to_string()]
    } else if let Some(alias) = alias {
        vec![alias]
    } else if source.contains("static ") {
        vec!["static".to_string()]
    } else {
        vec![]
    };
    Some(Import {
        specifier: text(target, src).split_whitespace().collect(),
        names,
        type_only: false,
        reexport: false,
        module: false,
    })
}

/// Type declarations at the top level or in a namespace (block or file-scoped).
fn declarations(node: Node, src: &[u8], namespace: Option<&str>, file: &mut ParsedFile) {
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "namespace_declaration" | "file_scoped_namespace_declaration" => {
                let name = child
                    .child_by_field_name("name")
                    .map(|n| text(n, src).split_whitespace().collect::<String>())
                    .unwrap_or_default();
                let full = match namespace {
                    Some(outer) if !name.is_empty() => format!("{outer}.{name}"),
                    _ => name,
                };
                if file.package.is_none() && !full.is_empty() {
                    file.package = Some(full.clone());
                }
                if child.kind() == "file_scoped_namespace_declaration" {
                    declarations(child, src, Some(&full), file);
                } else if let Some(body) = child.child_by_field_name("body") {
                    declarations(body, src, Some(&full), file);
                }
            }
            "declaration_list" => declarations(child, src, namespace, file),
            kind if TYPES.contains(&kind) => type_declaration(child, src, file),
            _ => {}
        }
    }
}

fn type_declaration(node: Node, src: &[u8], file: &mut ParsedFile) {
    let Some(name) = node.child_by_field_name("name") else {
        return;
    };
    let name = text(name, src).to_string();
    let kind = match node.kind() {
        "interface_declaration" => SymbolKind::Interface,
        "enum_declaration" => SymbolKind::Enum,
        "delegate_declaration" => SymbolKind::Type,
        _ => SymbolKind::Class,
    };
    let exported = is_public(node, src);
    // The type's own unit: its fields, properties, constructors, nested types, not its methods
    // (units of their own, with their own uses), except an interface's.
    let mut uses = BTreeSet::new();
    let mut members = BTreeSet::new();
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.kind() == "declaration_list" {
            let mut c = child.walk();
            for member in child.children(&mut c) {
                // An interface's methods are its own unit: their signatures use types.
                if member.kind() != "method_declaration" || node.kind() == "interface_declaration" {
                    collect(member, src, &mut uses, &mut members);
                }
            }
        } else {
            collect(child, src, &mut uses, &mut members);
        }
    }
    uses.remove(&name);
    file.symbols
        .push(symbol_at(&name, kind, exported, node, uses, members));

    let mut cursor = node.walk();
    let bases: Vec<String> = node
        .named_children(&mut cursor)
        .filter(|n| n.kind() == "base_list")
        .flat_map(|list| {
            let mut c = list.walk();
            list.named_children(&mut c)
                .map(|b| base_name(b, src))
                .collect::<Vec<_>>()
        })
        .filter(|b| !b.is_empty())
        .collect();
    if !bases.is_empty() {
        file.bases.insert(name.clone(), bases);
    }

    let Some(body) = node.child_by_field_name("body") else {
        return;
    };
    let mut cursor = body.walk();
    let methods: Vec<Node> = body
        .named_children(&mut cursor)
        .filter(|m| matches!(m.kind(), "method_declaration" | "constructor_declaration"))
        .collect();
    if kind == SymbolKind::Interface {
        let mut cursor = body.walk();
        for member in body.named_children(&mut cursor) {
            if let Some(m) = member.child_by_field_name("name")
                && matches!(member.kind(), "method_declaration" | "property_declaration")
            {
                file.interface_methods
                    .insert(format!("{name}.{}", text(m, src)));
            }
        }
        return;
    }
    let siblings: BTreeSet<String> = methods
        .iter()
        .filter_map(|m| {
            m.child_by_field_name("name")
                .map(|n| text(n, src).to_string())
        })
        .collect();
    for method in methods {
        let constructor = method.kind() == "constructor_declaration";
        let own = match method.child_by_field_name("name") {
            Some(_) if constructor => "constructor".to_string(),
            Some(n) => text(n, src).to_string(),
            None => continue,
        };
        let mut uses = BTreeSet::new();
        let mut members = BTreeSet::new();
        collect(method, src, &mut uses, &mut members);
        // `Validate(n)` in a method of the same class is a call of its sibling.
        for sibling in &siblings {
            if uses.remove(sibling) {
                members.insert(sibling.clone());
            }
        }
        uses.remove(&own);
        // An override must be there for the class to compile (an abstract member), and it isn't
        // called through the class's own name: it stays in the class's unit.
        let kind = if has_modifier(method, src, "override") {
            SymbolKind::Field
        } else {
            SymbolKind::Method
        };
        let exported = is_public(method, src);
        let full = format!("{name}.{own}");
        file.symbols
            .push(symbol_at(&full, kind, exported, method, uses, members));
        // An extension method (`this IEndpointRouteBuilder app`) is called as a member of what it
        // extends: the graph finds it by name.
        if is_extension(method, src) {
            file.augments.insert(full);
        }
    }
}

/// `INoteStore`, `IRepository<Note>` → "IRepository", `Notes.Domain.Entity` → "Entity".
fn base_name(node: Node, src: &[u8]) -> String {
    let raw = text(node, src);
    let raw = raw.split('(').next().unwrap_or(raw); // a record's primary constructor arguments
    let raw = raw.split('<').next().unwrap_or(raw);
    raw.rsplit('.').next().unwrap_or(raw).trim().to_string()
}

fn has_modifier(node: Node, src: &[u8], modifier: &str) -> bool {
    let mut cursor = node.walk();
    node.children(&mut cursor)
        .any(|c| c.kind() == "modifier" && text(c, src) == modifier)
}

fn is_public(node: Node, src: &[u8]) -> bool {
    has_modifier(node, src, "public")
}

fn is_extension(method: Node, src: &[u8]) -> bool {
    if !has_modifier(method, src, "static") {
        return false;
    }
    method
        .child_by_field_name("parameters")
        .and_then(|p| p.named_child(0))
        .is_some_and(|first| {
            let mut c = first.walk();
            first
                .children(&mut c)
                .any(|m| m.kind() == "modifier" && text(m, src) == "this")
                || text(first, src).trim_start().starts_with("this ")
        })
}

/// Declaration names that aren't uses: a variable, a parameter, a member's own name.
const DECLARES: [&str; 12] = [
    "variable_declarator",
    "parameter",
    "method_declaration",
    "constructor_declaration",
    "property_declaration",
    "local_function_statement",
    "enum_member_declaration",
    "class_declaration",
    "record_declaration",
    "struct_declaration",
    "interface_declaration",
    "enum_declaration",
];

/// Identifiers used; `x.Name` and calls `Name(…)` as members.
fn collect(node: Node, src: &[u8], uses: &mut BTreeSet<String>, members: &mut BTreeSet<String>) {
    match node.kind() {
        "identifier" => {
            uses.insert(text(node, src).to_string());
            return;
        }
        "member_access_expression" => {
            if let Some(name) = node.child_by_field_name("name") {
                // `services.AddSingleton<INoteStore, MemoryNoteStore>()`: the type arguments
                // are uses.
                let mut cursor = name.walk();
                for child in name.named_children(&mut cursor).skip(1) {
                    collect(child, src, uses, members);
                }
                let name = match name.kind() {
                    "generic_name" => name.named_child(0).unwrap_or(name),
                    _ => name,
                };
                members.insert(text(name, src).to_string());
            }
            if let Some(expression) = node.child_by_field_name("expression") {
                collect(expression, src, uses, members);
            }
            return;
        }
        "invocation_expression" => {
            if let Some(function) = node.child_by_field_name("function")
                && function.kind() == "identifier"
            {
                members.insert(text(function, src).to_string());
            }
        }
        "comment" | "string_literal" | "verbatim_string_literal" | "raw_string_literal" => return,
        _ => {}
    }
    let declares = DECLARES.contains(&node.kind());
    let mut cursor = node.walk();
    for (i, child) in node.children(&mut cursor).enumerate() {
        if declares && node.field_name_for_child(i as u32) == Some("name") {
            continue;
        }
        collect(child, src, uses, members);
    }
}

/// The members a class needs to have, by the interfaces it lists (#134): the project's
/// interfaces' members. A library's interface (`IDisposable`, `IExceptionHandler`) can't be read:
/// then every public method is needed (None).
pub fn required_members(
    bases: &[String],
    interfaces: &BTreeMap<String, BTreeSet<String>>,
) -> Option<BTreeSet<String>> {
    let mut out = BTreeSet::new();
    for base in bases {
        match interfaces.get(base) {
            Some(members) => out.extend(members.iter().cloned()),
            None if base.len() > 1
                && base.starts_with('I')
                && base[1..].starts_with(|c: char| c.is_ascii_uppercase()) =>
            {
                return None;
            }
            None => {}
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = r#"global using System.Text;
using Notes.Domain;
using static System.Math;
using Store = Notes.Storage.MemoryNoteStore;

namespace Notes.Services;

/// The rules.
[Serializable]
public sealed class NoteService : INoteService, IDisposable
{
    private readonly INoteStore _store;
    public NoteService(INoteStore store) { _store = store; }

    [HttpGet("/x")]
    public Note Create(NoteInput input)
    {
        var n = new Note(1, input.Title); // Helper isn't used here
        Validate(n);
        return _store.Add(n);
    }

    private static void Validate(Note n) => Rules.Check(n.Title);
    public override string ToString() => "NoteService";
    public void Dispose() { }
}

internal static class NoteEndpoints
{
    public static IEndpointRouteBuilder MapNotes(this IEndpointRouteBuilder app) => app;
}

public record Note(int Id, string Title);
public interface INoteService { Note Create(NoteInput input); int Count { get; } }
enum Kind { A, B }
"#;

    #[test]
    fn csharp_usings_types_methods_and_uses() {
        let file = parse_csharp(SOURCE).unwrap();
        assert!(!file.has_errors);
        assert_eq!(file.package.as_deref(), Some("Notes.Services"));
        let usings: Vec<_> = file
            .imports
            .iter()
            .map(|i| (i.specifier.as_str(), i.names.join(",")))
            .collect();
        assert_eq!(
            usings,
            vec![
                ("System.Text", "global".to_string()),
                ("Notes.Domain", String::new()),
                ("System.Math", "static".to_string()),
                ("Notes.Storage.MemoryNoteStore", "Store".to_string()),
            ]
        );
        let symbols: Vec<_> = file
            .symbols
            .iter()
            .map(|s| (s.name.as_str(), s.kind, s.exported))
            .collect();
        assert_eq!(
            symbols,
            vec![
                ("NoteService", SymbolKind::Class, true),
                ("NoteService.constructor", SymbolKind::Method, true),
                ("NoteService.Create", SymbolKind::Method, true),
                ("NoteService.Validate", SymbolKind::Method, false),
                ("NoteService.ToString", SymbolKind::Field, true),
                ("NoteService.Dispose", SymbolKind::Method, true),
                ("NoteEndpoints", SymbolKind::Class, false),
                ("NoteEndpoints.MapNotes", SymbolKind::Method, true),
                ("Note", SymbolKind::Class, true),
                ("INoteService", SymbolKind::Interface, true),
                ("Kind", SymbolKind::Enum, false),
            ]
        );
        let create = &file.symbols[2];
        // The attribute and the doc comment's lines: the method starts at its attribute.
        assert_eq!(create.start_line, 15);
        for used in ["Note", "NoteInput"] {
            assert!(create.uses.contains(used), "{used}: {:?}", create.uses);
        }
        assert!(!create.uses.contains("Helper"), "comments aren't uses");
        for member in ["Title", "Add", "Validate"] {
            assert!(
                create.members.contains(member),
                "{member}: {:?}",
                create.members
            );
        }
        assert!(file.symbols[0].uses.contains("INoteStore"));
        // A class's own unit doesn't take its methods' uses; an interface's does.
        assert!(
            !file.symbols[0].uses.contains("NoteInput"),
            "{:?}",
            file.symbols[0].uses
        );
        let service = file
            .symbols
            .iter()
            .find(|s| s.name == "INoteService")
            .unwrap();
        assert!(service.uses.contains("NoteInput") && service.uses.contains("Note"));
        assert_eq!(
            file.bases["NoteService"],
            vec!["INoteService", "IDisposable"]
        );
        assert!(file.interface_methods.contains("INoteService.Create"));
        assert!(file.interface_methods.contains("INoteService.Count"));
        assert!(file.augments.contains("NoteEndpoints.MapNotes"));
        assert_eq!(file.exports, vec!["NoteService", "Note", "INoteService"]);
    }

    #[test]
    fn top_level_statements_are_one_unit() {
        let source = "using Notes.Services;\n\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddSingleton<INoteService, NoteService>();\nvar app = builder.Build();\napp.MapNotes();\napp.Run();\n\npublic partial class Program;\n";
        let file = parse_csharp(source).unwrap();
        assert_eq!(file.symbols.len(), 1);
        let program = &file.symbols[0];
        assert_eq!(
            (program.name.as_str(), program.kind),
            (TOP_LEVEL, SymbolKind::Variable)
        );
        assert_eq!((program.start_line, program.end_line), (1, 10));
        assert!(program.uses.contains("NoteService") && program.uses.contains("INoteService"));
        assert!(program.members.contains("MapNotes"));
    }

    #[test]
    fn a_class_needs_the_members_of_its_interfaces() {
        let interfaces = BTreeMap::from([(
            "INoteStore".to_string(),
            BTreeSet::from(["Add".to_string(), "All".to_string()]),
        )]);
        let needed = required_members(&["Base".into(), "INoteStore".into()], &interfaces);
        assert_eq!(
            needed,
            Some(BTreeSet::from(["Add".to_string(), "All".to_string()]))
        );
        assert_eq!(required_members(&["IDisposable".into()], &interfaces), None);
        assert_eq!(
            required_members(&["Entity".into()], &interfaces),
            Some(BTreeSet::new())
        );
    }
}
