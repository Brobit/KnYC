//! Go (#132): imports, top-level declarations and what each uses, from tree-sitter-go. A folder is
//! a package: its files see each other's declarations without imports (the graph adds that), and
//! an import names a package's folder through go.mod's module path ("example.com/notes/store").
//! Methods are top-level (`func (s *Store) Add`), named "Store.Add" like a class's methods.
//! Exported means capitalized.

use super::parse::{Import, ParsedFile, Symbol, SymbolKind, symbol_at, text};
use std::collections::BTreeSet;
use tree_sitter::{Node, Parser};

pub fn parse_go(source: &str) -> anyhow::Result<ParsedFile> {
    let mut parser = Parser::new();
    parser.set_language(&tree_sitter_go::LANGUAGE.into())?;
    let tree = parser
        .parse(source, None)
        .ok_or_else(|| anyhow::anyhow!("tree-sitter could not parse the file"))?;
    let root = tree.root_node();
    let src = source.as_bytes();
    let mut file = ParsedFile {
        has_errors: root.has_error(),
        ..ParsedFile::default()
    };
    let mut cursor = root.walk();
    for node in root.named_children(&mut cursor) {
        match node.kind() {
            "package_clause" => {
                let mut c = node.walk();
                file.package = node
                    .named_children(&mut c)
                    .find(|n| n.kind() == "package_identifier")
                    .map(|n| text(n, src).to_string());
            }
            "import_declaration" => imports(node, src, &mut file.imports),
            _ => declaration(node, src, &mut file),
        }
    }
    for symbol in &mut file.symbols {
        let own = symbol.name.rsplit('.').next().unwrap_or(&symbol.name);
        symbol.exported = own.chars().next().is_some_and(char::is_uppercase);
    }
    file.exports = file
        .symbols
        .iter()
        .filter(|s| s.exported && !s.name.contains('.'))
        .map(|s| s.name.clone())
        .collect();
    Ok(file)
}

/// The name an import binds when it has no alias: the path's last element, skipping a major
/// version ("github.com/go-chi/chi/v5" → "chi") and a ".vN" suffix ("gopkg.in/yaml.v3" → "yaml").
pub fn default_binding(path: &str) -> String {
    let mut parts: Vec<&str> = path.split('/').collect();
    if parts.len() > 1
        && parts.last().is_some_and(|p| {
            p.len() > 1 && p.starts_with('v') && p[1..].chars().all(|c| c.is_ascii_digit())
        })
    {
        parts.pop();
    }
    let last = parts.last().copied().unwrap_or(path);
    let last = match last.rsplit_once(".v") {
        Some((name, version)) if version.chars().all(|c| c.is_ascii_digit()) => name,
        _ => last,
    };
    last.trim_start_matches("go-").replace(['-', '.'], "_")
}

fn imports(node: Node, src: &[u8], out: &mut Vec<Import>) {
    let mut specs = Vec::new();
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "import_spec" => specs.push(child),
            "import_spec_list" => {
                let mut c = child.walk();
                specs.extend(
                    child
                        .named_children(&mut c)
                        .filter(|n| n.kind() == "import_spec"),
                );
            }
            _ => {}
        }
    }
    for spec in specs {
        let Some(path) = spec.child_by_field_name("path") else {
            continue;
        };
        let path = text(path, src)
            .trim_matches(|c| c == '"' || c == '`')
            .to_string();
        let binding = match spec.child_by_field_name("name") {
            // `_` imports for side effects, `.` merges the names into the file: no binding.
            Some(name) if matches!(name.kind(), "blank_identifier" | "dot") => "*".to_string(),
            Some(name) => text(name, src).to_string(),
            None => default_binding(&path),
        };
        out.push(Import {
            specifier: path,
            names: vec![binding],
            type_only: false,
            reexport: false,
            module: true,
        });
    }
}

/// A top-level declaration: a function, a method (`Type.Method`), types (a struct is a class),
/// variables and constants. Interfaces also give the method names a type may need to implement.
fn declaration(node: Node, src: &[u8], file: &mut ParsedFile) {
    match node.kind() {
        "function_declaration" => {
            if let Some(name) = node.child_by_field_name("name") {
                let name = text(name, src).to_string();
                file.symbols
                    .push(symbol(&name, SymbolKind::Function, node, src));
            }
        }
        "method_declaration" => {
            let receiver = node
                .child_by_field_name("receiver")
                .and_then(|r| receiver_type(r, src));
            if let (Some(receiver), Some(name)) = (receiver, node.child_by_field_name("name")) {
                let full = format!("{receiver}.{}", text(name, src));
                file.symbols
                    .push(symbol(&full, SymbolKind::Method, node, src));
            }
        }
        "type_declaration" => {
            let mut cursor = node.walk();
            let specs: Vec<_> = node
                .named_children(&mut cursor)
                .filter(|n| matches!(n.kind(), "type_spec" | "type_alias"))
                .collect();
            for spec in specs {
                let Some(name) = spec.child_by_field_name("name") else {
                    continue;
                };
                let name = text(name, src).to_string();
                let kind = match spec.child_by_field_name("type").map(|t| t.kind()) {
                    Some("struct_type") => SymbolKind::Class,
                    Some("interface_type") => {
                        if let Some(t) = spec.child_by_field_name("type") {
                            interface_methods(t, src, &mut file.interface_methods);
                        }
                        SymbolKind::Interface
                    }
                    _ => SymbolKind::Type,
                };
                // One type in a `type ( … )` group: its own spec; alone: the whole declaration.
                let at = if node.named_child_count() == 1 {
                    node
                } else {
                    spec
                };
                file.symbols.push(symbol(&name, kind, at, src));
            }
        }
        "var_declaration" | "const_declaration" => {
            let mut specs = Vec::new();
            collect_specs(node, &mut specs);
            let single = specs.len() == 1;
            for spec in specs {
                let mut cursor = spec.walk();
                let names: Vec<String> = spec
                    .children_by_field_name("name", &mut cursor)
                    .map(|n| text(n, src).to_string())
                    .filter(|n| n != "_")
                    .collect();
                for name in names {
                    let at = if single { node } else { spec };
                    file.symbols
                        .push(symbol(&name, SymbolKind::Variable, at, src));
                }
            }
        }
        _ => {}
    }
}

fn collect_specs<'a>(node: Node<'a>, out: &mut Vec<Node<'a>>) {
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "var_spec" | "const_spec" => out.push(child),
            "var_spec_list" | "const_spec_list" => collect_specs(child, out),
            _ => {}
        }
    }
}

/// `(s *Store)`, `(Store)`, `(s *Cache[K, V])` → "Store" / "Cache".
fn receiver_type(receiver: Node, src: &[u8]) -> Option<String> {
    let mut found = None;
    let mut stack = vec![receiver];
    while let Some(node) = stack.pop() {
        if node.kind() == "type_identifier" {
            found = Some(text(node, src).to_string());
            break;
        }
        // A generic receiver's type arguments come after its name: look at the name only.
        if node.kind() == "generic_type" {
            if let Some(t) = node.child_by_field_name("type") {
                stack.push(t);
            }
            continue;
        }
        let mut cursor = node.walk();
        let children: Vec<_> = node.named_children(&mut cursor).collect();
        stack.extend(children.into_iter().rev());
    }
    found
}

fn interface_methods(node: Node, src: &[u8], out: &mut BTreeSet<String>) {
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if matches!(child.kind(), "method_elem" | "method_spec")
            && let Some(name) = child.child_by_field_name("name")
        {
            out.insert(text(name, src).to_string());
        }
    }
}

fn symbol(name: &str, kind: SymbolKind, node: Node, src: &[u8]) -> Symbol {
    let mut uses = BTreeSet::new();
    let mut members = BTreeSet::new();
    collect(node, src, &mut uses, &mut members);
    let mut locals = BTreeSet::new();
    if matches!(kind, SymbolKind::Function | SymbolKind::Method) {
        bound(node, src, &mut locals);
    }
    let own = name.rsplit('.').next().unwrap_or(name);
    uses.retain(|u| u != own && !locals.contains(u));
    symbol_at(name, kind, false, node, uses, members)
}

/// Identifiers and type names used; `x.Field` and `pkg.Name` as members of what's before the dot.
fn collect(node: Node, src: &[u8], uses: &mut BTreeSet<String>, members: &mut BTreeSet<String>) {
    match node.kind() {
        "identifier" | "type_identifier" | "package_identifier" => {
            uses.insert(text(node, src).to_string());
        }
        "selector_expression" => {
            if let Some(field) = node.child_by_field_name("field") {
                members.insert(text(field, src).to_string());
            }
            if let Some(operand) = node.child_by_field_name("operand") {
                collect(operand, src, uses, members);
            }
            return;
        }
        "qualified_type" => {
            if let Some(package) = node.child_by_field_name("package") {
                uses.insert(text(package, src).to_string());
            }
            if let Some(name) = node.child_by_field_name("name") {
                members.insert(text(name, src).to_string());
            }
            return;
        }
        // A struct's fields and a literal's keys name fields, not variables.
        "field_declaration" => {
            if let Some(t) = node.child_by_field_name("type") {
                collect(t, src, uses, members);
            }
            return;
        }
        _ => {}
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        collect(child, src, uses, members);
    }
}

/// Names a function binds: its receiver, parameters and results, `:=`, `var`, `const`, `range`,
/// and the same in the function literals it holds. Shadowing isn't tracked: a local named like a
/// package declaration hides it in the whole function.
fn bound(node: Node, src: &[u8], out: &mut BTreeSet<String>) {
    match node.kind() {
        "parameter_declaration" | "variadic_parameter_declaration" | "var_spec" | "const_spec" => {
            let mut cursor = node.walk();
            for name in node.children_by_field_name("name", &mut cursor) {
                out.insert(text(name, src).to_string());
            }
        }
        "short_var_declaration" | "range_clause" | "receive_statement" => {
            if let Some(left) = node.child_by_field_name("left") {
                let mut cursor = left.walk();
                for name in left.named_children(&mut cursor) {
                    if name.kind() == "identifier" {
                        out.insert(text(name, src).to_string());
                    }
                }
                if left.kind() == "identifier" {
                    out.insert(text(left, src).to_string());
                }
            }
        }
        "type_switch_statement" => {
            if let Some(alias) = node.child_by_field_name("alias") {
                let mut cursor = alias.walk();
                for name in alias.named_children(&mut cursor) {
                    out.insert(text(name, src).to_string());
                }
            }
        }
        _ => {}
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        bound(child, src, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STORE: &str = r#"package notes

import (
	"errors"
	"sync"

	str "strings"
	_ "embed"
	"example.com/notes/internal/model"
)

var ErrNotFound = errors.New("not found")

const (
	maxNotes = 100
	prefix   = "n"
)

// Store keeps notes.
type Store interface {
	Get(id int) (model.Note, error)
	List() []model.Note
}

type MemoryStore struct {
	mu    sync.Mutex
	notes map[int]model.Note
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{notes: map[int]model.Note{}}
}

func (s *MemoryStore) Get(id int) (model.Note, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	note, ok := s.notes[id]
	if !ok {
		return model.Note{}, ErrNotFound
	}
	return note, nil
}

func (s *MemoryStore) count() int {
	for id := range s.notes {
		_ = id
	}
	return len(str.TrimSpace(prefix))
}
"#;

    #[test]
    fn go_declarations_imports_and_uses() {
        let f = parse_go(STORE).unwrap();
        assert!(!f.has_errors);
        assert_eq!(f.package.as_deref(), Some("notes"));
        let imports: Vec<_> = f
            .imports
            .iter()
            .map(|i| (i.specifier.as_str(), i.names[0].as_str()))
            .collect();
        assert_eq!(
            imports,
            [
                ("errors", "errors"),
                ("sync", "sync"),
                ("strings", "str"),
                ("embed", "*"),
                ("example.com/notes/internal/model", "model"),
            ]
        );
        let names: Vec<_> = f
            .symbols
            .iter()
            .map(|s| (s.name.as_str(), s.kind, s.exported))
            .collect();
        assert_eq!(
            names,
            [
                ("ErrNotFound", SymbolKind::Variable, true),
                ("maxNotes", SymbolKind::Variable, false),
                ("prefix", SymbolKind::Variable, false),
                ("Store", SymbolKind::Interface, true),
                ("MemoryStore", SymbolKind::Class, true),
                ("NewMemoryStore", SymbolKind::Function, true),
                ("MemoryStore.Get", SymbolKind::Method, true),
                ("MemoryStore.count", SymbolKind::Method, false),
            ]
        );
        assert_eq!(
            f.exports,
            ["ErrNotFound", "Store", "MemoryStore", "NewMemoryStore"]
        );
        assert_eq!(
            f.interface_methods.iter().collect::<Vec<_>>(),
            ["Get", "List"]
        );
        let get = f
            .symbols
            .iter()
            .find(|s| s.name == "MemoryStore.Get")
            .unwrap();
        // The receiver's type and the package-level error; not the locals.
        assert!(get.uses.contains("MemoryStore") && get.uses.contains("ErrNotFound"));
        assert!(get.uses.contains("model") && get.members.contains("Note"));
        assert!(!get.uses.contains("note") && !get.uses.contains("s") && !get.uses.contains("id"));
        assert!(get.members.contains("Lock"));
        let count = f
            .symbols
            .iter()
            .find(|s| s.name == "MemoryStore.count")
            .unwrap();
        assert!(count.uses.contains("str") && count.uses.contains("prefix"));
        let store = f.symbols.iter().find(|s| s.name == "MemoryStore").unwrap();
        // Field names aren't uses; their types are.
        assert!(store.uses.contains("sync") && !store.uses.contains("notes"));
        let max = f.symbols.iter().find(|s| s.name == "maxNotes").unwrap();
        assert_eq!((max.start_line, max.end_line), (15, 15));
    }

    #[test]
    fn import_bindings() {
        assert_eq!(default_binding("net/http"), "http");
        assert_eq!(default_binding("github.com/go-chi/chi/v5"), "chi");
        assert_eq!(default_binding("gopkg.in/yaml.v3"), "yaml");
        assert_eq!(default_binding("github.com/gin-gonic/gin"), "gin");
    }
}
