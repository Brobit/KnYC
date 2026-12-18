//! Database files in the code graph (#98): a Prisma schema's models and enums become symbols, so
//! a step can introduce them one by one; a SQL file (a migration) is one whole-file unit that
//! knows the tables it touches. The edges between them and the code are added in `mod.rs`.

use super::parse::{ParsedFile, Symbol, SymbolKind};
use regex::Regex;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

static BLOCK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*(model|enum|view|type)\s+(\w+)\s*\{").unwrap());
static FIELD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*\w+\s+(\w+)(\[\]|\?)?(.*)$").unwrap());
static MAP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"@@map\(\s*"([^"]+)""#).unwrap());
static TABLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)\b(?:CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|INSERT\s+INTO|INDEX\s+\S+\s+ON|REFERENCES)\s+["`\[]?(\w+)"#,
    )
    .unwrap()
});

/// Models, views and composite types (→ `Class`) and enums, with what each needs: the enums and
/// types its fields use, and the models it holds a foreign key to (`@relation(fields: …)`). The
/// other side of a relation (`books Book[]`) needs nothing: it's a view of the same foreign key,
/// left out of a step until its model exists. `generator` and `datasource` aren't symbols: they
/// are the file's setup, always there.
pub fn parse_prisma(source: &str) -> ParsedFile {
    let lines: Vec<&str> = source.lines().collect();
    let mut blocks = Vec::new();
    let mut has_errors = false;
    let mut i = 0;
    while i < lines.len() {
        if let Some(c) = BLOCK.captures(lines[i]) {
            let end = (i + 1..lines.len()).find(|&j| lines[j].trim_start().starts_with('}'));
            let Some(end) = end else {
                has_errors = true;
                break;
            };
            blocks.push((c[1].to_string(), c[2].to_string(), i, end));
            i = end;
        }
        i += 1;
    }

    let enums: BTreeSet<&str> = blocks
        .iter()
        .filter(|b| b.0 == "enum")
        .map(|b| b.1.as_str())
        .collect();
    let types: BTreeSet<&str> = blocks
        .iter()
        .filter(|b| b.0 == "type")
        .map(|b| b.1.as_str())
        .collect();
    let models: BTreeSet<&str> = blocks
        .iter()
        .filter(|b| b.0 == "model" || b.0 == "view")
        .map(|b| b.1.as_str())
        .collect();

    let mut file = ParsedFile {
        has_errors,
        ..ParsedFile::default()
    };
    for (keyword, name, start, end) in &blocks {
        let mut uses = BTreeSet::new();
        let mut table = name.clone();
        if keyword != "enum" {
            for line in &lines[start + 1..*end] {
                let line = line.split("//").next().unwrap_or_default();
                if let Some(m) = MAP.captures(line) {
                    table = m[1].to_string();
                }
                let Some(field) = FIELD.captures(line) else {
                    continue;
                };
                let ty = &field[1];
                let rest = &field[3];
                let owns_key = rest.contains("@relation(") && rest.contains("fields:");
                if enums.contains(ty) || types.contains(ty) || (models.contains(ty) && owns_key) {
                    uses.insert(ty.to_string());
                }
            }
            if keyword == "model" || keyword == "view" {
                file.tables.insert(table.to_lowercase(), name.clone());
            }
        }
        file.exports.push(name.clone());
        file.symbols.push(Symbol {
            name: name.clone(),
            kind: if keyword == "enum" {
                SymbolKind::Enum
            } else {
                SymbolKind::Class
            },
            exported: true,
            start_line: start + 1,
            end_line: end + 1,
            uses,
            members: BTreeSet::new(),
            outer_members: BTreeSet::new(),
        });
    }
    file
}

/// A SQL file has no symbols (one unit); it records the tables it creates, changes, indexes or
/// references. SQLite's table rebuilds (`new_Book`) count as `Book`.
pub fn parse_sql(source: &str) -> ParsedFile {
    ParsedFile {
        tables: sql_tables(source),
        ..ParsedFile::default()
    }
}

fn sql_tables(source: &str) -> BTreeMap<String, String> {
    let mut tables = BTreeMap::new();
    for line in source.lines().filter(|l| !l.trim_start().starts_with("--")) {
        for c in TABLE.captures_iter(line) {
            let name = c[1].to_lowercase();
            let name = name.strip_prefix("new_").unwrap_or(&name).to_string();
            tables.insert(name, String::new());
        }
    }
    tables
}

static DRIZZLE_TABLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?m)^\s*export\s+const\s+(\w+)\s*=\s*(?:sqliteTable|pgTable|mysqlTable)\(\s*["'`](\w+)["'`]"#)
        .unwrap()
});
static ENTITY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"@Entity\(\s*(?:["'`](\w+)["'`])?[^)]*\)\s*(?:export\s+)?(?:default\s+)?class\s+(\w+)"#,
    )
    .unwrap()
});

/// The tables a TypeScript file defines or migrates (#99): Drizzle tables (`export const books =
/// sqliteTable("books", …)`, table → variable) and TypeORM entities (`@Entity() class BookLoan`,
/// "book_loan" → class); in a migration file (its path says so), the tables its SQL strings touch.
pub fn ts_tables(source: &str, path: &str) -> BTreeMap<String, String> {
    let mut tables = BTreeMap::new();
    for c in DRIZZLE_TABLE.captures_iter(source) {
        tables.insert(c[2].to_lowercase(), c[1].to_string());
    }
    for c in ENTITY.captures_iter(source) {
        let table = c
            .get(1)
            .map_or_else(|| snake_case(&c[2]), |t| t.as_str().to_lowercase());
        tables.insert(table, c[2].to_string());
    }
    if tables.is_empty() && path.to_lowercase().contains("migration") {
        return sql_tables(source);
    }
    tables
}

static DJANGO_MODEL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^class\s+(\w+)\s*\(\s*(?:\w+\.)*Model\s*[,)]").unwrap());
static DJANGO_OPERATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"\b(?:(?:CreateModel|DeleteModel|RenameModel|AlterModel\w*|Alter\w*Together)\(\s*(?:old_)?name|model_name)\s*=\s*['"](\w+)['"]"#,
    )
    .unwrap()
});
static DJANGO_TO: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bto\s*=\s*['"](\w+)\.(\w+)['"]"#).unwrap());

/// The tables a Django file defines or migrates (#130), named as Django names them
/// (`<app>_<model>`): `class Book(models.Model)` in `catalog/models.py` is "catalog_book" → Book;
/// a migration in `catalog/migrations/` touches the models its operations name, and the ones its
/// foreign keys point to (`to='catalog.author'`).
pub fn django_tables(source: &str, path: &str) -> BTreeMap<String, String> {
    let mut tables = BTreeMap::new();
    let parts: Vec<&str> = path.split('/').collect();
    let app_before = |folder: &str| {
        let i = parts
            .iter()
            .position(|p| *p == folder || *p == format!("{folder}.py"))?;
        i.checked_sub(1).map(|a| parts[a].to_lowercase())
    };
    if let Some(app) = app_before("migrations") {
        if !source.contains("class Migration") {
            return tables;
        }
        for c in DJANGO_OPERATION.captures_iter(source) {
            tables.insert(format!("{app}_{}", c[1].to_lowercase()), String::new());
        }
        for c in DJANGO_TO.captures_iter(source) {
            let table = format!("{}_{}", c[1].to_lowercase(), c[2].to_lowercase());
            tables.insert(table, String::new());
        }
    } else if let Some(app) = app_before("models") {
        for c in DJANGO_MODEL.captures_iter(source) {
            tables.insert(format!("{app}_{}", c[1].to_lowercase()), c[1].to_string());
        }
    }
    tables
}

static PY_CLASS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^class\s+(\w+)\s*\(").unwrap());
static SA_TABLENAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?m)^[ \t]+__tablename__\s*(?::[^=\n]*)?=\s*['"](\w+)['"]"#).unwrap()
});
static ALEMBIC_OPERATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"\bop\.(?:create_table|drop_table|add_column|drop_column|alter_column|batch_alter_table|create_unique_constraint|create_check_constraint|bulk_insert)\(\s*['"](\w+)['"]"#,
    )
    .unwrap()
});
static ALEMBIC_RENAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\bop\.rename_table\(\s*['"](\w+)['"]\s*,\s*['"](\w+)['"]"#).unwrap()
});
static ALEMBIC_INDEX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\bop\.(?:create_index|drop_index)\([^,()]*(?:\([^()]*\))?[^,()]*,\s*(?:table_name\s*=\s*)?['"](\w+)['"]"#).unwrap()
});
static SA_FOREIGN_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\bForeignKey(?:Constraint)?\((?:[^()'"]|'[^'.]*'|"[^".]*"|\[[^\]]*?)*?['"](\w+)\.\w+['"]"#).unwrap()
});

/// The tables a SQLAlchemy model file or an Alembic migration touches (#131): a mapped class with
/// `__tablename__ = "links"` is "links" → Link; a migration (a file under `versions/` with a
/// `revision`) touches the tables its `op.*` calls name, and the ones its foreign keys point to.
pub fn sqlalchemy_tables(source: &str, path: &str) -> BTreeMap<String, String> {
    let mut tables = BTreeMap::new();
    let migration = path.split('/').rev().skip(1).any(|d| d == "versions")
        && source.contains("revision")
        && source.contains("def upgrade");
    if migration {
        for c in ALEMBIC_OPERATION.captures_iter(source) {
            tables.insert(c[1].to_string(), String::new());
        }
        for c in ALEMBIC_RENAME.captures_iter(source) {
            tables.insert(c[1].to_string(), String::new());
            tables.insert(c[2].to_string(), String::new());
        }
        for c in ALEMBIC_INDEX.captures_iter(source) {
            tables.insert(c[1].to_string(), String::new());
        }
        for c in SA_FOREIGN_KEY.captures_iter(source) {
            tables.insert(c[1].to_string(), String::new());
        }
        return tables;
    }
    let classes: Vec<_> = PY_CLASS.captures_iter(source).collect();
    for c in SA_TABLENAME.captures_iter(source) {
        let at = c.get(0).unwrap().start();
        if let Some(class) = classes
            .iter()
            .rev()
            .find(|k| k.get(0).unwrap().start() < at)
        {
            tables.insert(c[1].to_string(), class[1].to_string());
        }
    }
    tables
}

// EF Core (#135): a migration's operations name their tables (`CreateTable(name: "Notes"`,
// `table: "Notes"`, `principalTable: "Users"`); a migration's designer file and the model
// snapshot name them in `ToTable("Notes")`.
static EF_TABLE_OPERATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b(?:CreateTable|DropTable|RenameTable)\s*\(\s*name\s*:\s*"(\w+)""#).unwrap()
});
static EF_TABLE_ARGUMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\b(?:table|principalTable|newName)\s*:\s*"(\w+)""#).unwrap());
static EF_TO_TABLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\.ToTable\(\s*"(\w+)""#).unwrap());
static EF_MIGRATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:class\s+\w+\s*:\s*(?:Migration|ModelSnapshot)\b|override\s+void\s+(?:Up|BuildTargetModel|BuildModel)\s*\()").unwrap()
});
/// `[Table("notes")]` on an entity class.
static EF_TABLE_ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\[\s*Table\(\s*"(\w+)"[^\]]*\]\s*(?:\[[^\]]*\]\s*)*(?:(?:public|internal|sealed|partial|abstract)\s+)*(?:class|record)\s+(\w+)"#).unwrap()
});
/// A DbContext's `DbSet<Note> Notes`: the entity, and the table it maps to by convention.
static EF_DB_SET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bDbSet<\s*(\w+)\s*>\s+(\w+)").unwrap());
/// `modelBuilder.Entity<Note>().ToTable("notes")` / `Entity<Note>(b => b.ToTable("notes")`.
static EF_ENTITY_TO_TABLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\bEntity<\s*(\w+)\s*>\s*\(\s*\)\s*\.ToTable\(\s*"(\w+)"|\bEntity<\s*(\w+)\s*>\s*\(\s*(\w+)\s*=>\s*\{?\s*\w+\.ToTable\(\s*"(\w+)""#).unwrap()
});

/// EF Core (#135): the tables a C# file maps or touches, lower-cased. A migration, its designer
/// file or the model snapshot touch tables (→ ""); an entity with `[Table("x")]` maps one.
/// Entities named by a DbContext's `DbSet<T>` are found across files (`ef_db_sets`).
pub fn csharp_tables(source: &str) -> BTreeMap<String, String> {
    let mut tables = BTreeMap::new();
    if EF_MIGRATION.is_match(source) {
        for c in EF_TABLE_OPERATION
            .captures_iter(source)
            .chain(EF_TABLE_ARGUMENT.captures_iter(source))
            .chain(EF_TO_TABLE.captures_iter(source))
        {
            tables.insert(c[1].to_lowercase(), String::new());
        }
        return tables;
    }
    for c in EF_TABLE_ATTRIBUTE.captures_iter(source) {
        tables.insert(c[1].to_lowercase(), c[2].to_string());
    }
    tables
}

/// A DbContext's entities and their tables (`DbSet<NoteRecord> Notes` → ("NoteRecord", "notes")),
/// a `ToTable` in OnModelCreating winning over the DbSet's name.
pub fn ef_db_sets(source: &str) -> Vec<(String, String)> {
    let mut named: BTreeMap<String, String> = BTreeMap::new();
    for c in EF_ENTITY_TO_TABLE.captures_iter(source) {
        let (entity, table) = match (c.get(1), c.get(2), c.get(3), c.get(5)) {
            (Some(e), Some(t), _, _) | (_, _, Some(e), Some(t)) => (e.as_str(), t.as_str()),
            _ => continue,
        };
        named.insert(entity.to_string(), table.to_lowercase());
    }
    EF_DB_SET
        .captures_iter(source)
        .map(|c| {
            let entity = c[1].to_string();
            let table = named
                .get(&entity)
                .cloned()
                .unwrap_or_else(|| c[2].to_lowercase());
            (entity, table)
        })
        .collect()
}

/// TypeORM's default table name: "BookLoan" → "book_loan".
fn snake_case(name: &str) -> String {
    let mut out = String::new();
    for (i, ch) in name.chars().enumerate() {
        if ch.is_uppercase() && i > 0 {
            out.push('_');
        }
        out.extend(ch.to_lowercase());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn django_models_and_migrations() {
        let models = "from django.db import models\n\nclass Author(models.Model):\n    name = models.CharField(max_length=200)\n\nclass Book(models.Model):\n    author = models.ForeignKey(Author, on_delete=models.PROTECT)\n\nclass Meta:\n    pass\n";
        let t = django_tables(models, "catalog/models.py");
        assert_eq!(
            t.into_iter().collect::<Vec<_>>(),
            vec![
                ("catalog_author".into(), "Author".into()),
                ("catalog_book".into(), "Book".into())
            ]
        );
        let migration = "class Migration(migrations.Migration):\n    operations = [\n        migrations.CreateModel(\n            name='Loan',\n            fields=[('book', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to='catalog.book'))],\n        ),\n        migrations.AddField(model_name='author', name='born', field=models.IntegerField()),\n    ]\n";
        let t = django_tables(migration, "apps/catalog/migrations/0002_loans.py");
        assert_eq!(
            t.keys().collect::<Vec<_>>(),
            vec!["catalog_author", "catalog_book", "catalog_loan"]
        );
        assert!(t.values().all(String::is_empty));
        assert!(django_tables("", "catalog/migrations/__init__.py").is_empty());
        assert!(django_tables(models, "catalog/views.py").is_empty());
    }

    #[test]
    fn sqlalchemy_models_and_alembic_migrations() {
        let models = "class Base(DeclarativeBase):\n    pass\n\n\nclass Link(Base):\n    __tablename__ = \"links\"\n    id: Mapped[int] = mapped_column(primary_key=True)\n\n\nclass Click(Base):\n    __tablename__: str = 'clicks'\n    link_id: Mapped[int] = mapped_column(ForeignKey(\"links.id\"))\n";
        let t = sqlalchemy_tables(models, "links/models.py");
        assert_eq!(
            t.into_iter().collect::<Vec<_>>(),
            vec![
                ("clicks".into(), "Click".into()),
                ("links".into(), "Link".into())
            ]
        );
        let migration = "revision = '0002'\ndown_revision = '0001'\n\ndef upgrade() -> None:\n    op.create_table('clicks',\n    sa.Column('link_id', sa.Integer(), nullable=False),\n    sa.ForeignKeyConstraint(['link_id'], ['links.id'], ondelete='CASCADE'),\n    )\n    op.create_index(op.f('ix_tags_name'), 'tags', ['name'])\n    with op.batch_alter_table('users', schema=None) as batch_op:\n        batch_op.add_column(sa.Column('title', sa.String(200)))\n";
        let t = sqlalchemy_tables(migration, "alembic/versions/0002_clicks.py");
        assert_eq!(
            t.keys().collect::<Vec<_>>(),
            vec!["clicks", "links", "tags", "users"]
        );
        assert!(t.values().all(String::is_empty));
        assert!(sqlalchemy_tables(migration, "links/services.py").is_empty());
        assert!(sqlalchemy_tables("x = 1\n", "alembic/env.py").is_empty());
    }

    const SCHEMA: &str = r#"generator client {
  provider = "prisma-client"
}

datasource db {
  provider = "sqlite"
}

enum Role {
  READER
  LIBRARIAN
}

/// A writer.
model Author {
  id    Int    @id
  books Book[]
}

model Book {
  id       Int    @id
  author   Author @relation(fields: [authorId], references: [id])
  authorId Int
  cover    Cover?
}

model Cover {
  id     Int  @id
  book   Book @relation(fields: [bookId], references: [id])
  bookId Int  @unique
}

model Member {
  id   Int  @id
  role Role @default(READER)

  @@map("members")
}
"#;

    #[test]
    fn models_need_their_enums_and_the_models_they_hold_a_key_to() {
        let file = parse_prisma(SCHEMA);
        let summary: Vec<_> = file
            .symbols
            .iter()
            .map(|s| {
                (
                    s.name.as_str(),
                    s.kind,
                    s.start_line,
                    s.end_line,
                    s.uses.iter().cloned().collect::<Vec<_>>(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                ("Role", SymbolKind::Enum, 9, 12, vec![]),
                ("Author", SymbolKind::Class, 15, 18, vec![]),
                (
                    "Book",
                    SymbolKind::Class,
                    20,
                    25,
                    vec!["Author".to_string()]
                ),
                ("Cover", SymbolKind::Class, 27, 31, vec!["Book".to_string()]),
                (
                    "Member",
                    SymbolKind::Class,
                    33,
                    38,
                    vec!["Role".to_string()]
                ),
            ]
        );
        assert_eq!(
            file.tables.get("members").map(String::as_str),
            Some("Member")
        );
        assert_eq!(file.tables.get("book").map(String::as_str), Some("Book"));
        assert!(!file.has_errors);
    }

    #[test]
    fn drizzle_tables_typeorm_entities_and_typescript_migrations() {
        let drizzle = r#"export const books = sqliteTable(
  "books",
  { id: integer().primaryKey() },
);
export const authorsRelations = relations(authors, () => ({}));"#;
        assert_eq!(
            ts_tables(drizzle, "src/db/schema.ts")
                .into_iter()
                .collect::<Vec<_>>(),
            vec![("books".to_string(), "books".to_string())]
        );

        let entity = "@Entity()\nexport class BookLoan {}\n@Entity(\"people\")\nclass Person {}\n";
        assert_eq!(
            ts_tables(entity, "src/entities/loan.ts")
                .into_iter()
                .collect::<Vec<_>>(),
            vec![
                ("book_loan".to_string(), "BookLoan".to_string()),
                ("people".to_string(), "Person".to_string())
            ]
        );

        let migration = "await queryRunner.query(`CREATE TABLE \"author\" (\"id\" integer)`);";
        assert_eq!(
            ts_tables(migration, "src/db/migrations/1-init.ts")
                .into_keys()
                .collect::<Vec<_>>(),
            vec!["author"]
        );
        assert!(ts_tables(migration, "src/queries/raw.ts").is_empty());
    }

    #[test]
    fn a_migration_knows_its_tables() {
        let sql = r#"-- CreateTable
CREATE TABLE "Loan" (
    "id" INTEGER NOT NULL PRIMARY KEY,
    CONSTRAINT "Loan_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Member_email_key" ON "Member"("email");
CREATE TABLE "new_Author" ("id" INTEGER);
"#;
        let tables: Vec<_> = parse_sql(sql).tables.into_keys().collect();
        assert_eq!(tables, vec!["author", "book", "loan", "member"]);
    }

    #[test]
    fn ef_core_entities_contexts_and_migrations() {
        let context = r#"
public class ShopContext(DbContextOptions<ShopContext> options) : DbContext(options)
{
    public DbSet<Product> Products => Set<Product>();
    public DbSet<OrderLine> Lines { get; set; } = null!;
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<OrderLine>(line => line.ToTable("order_lines"));
    }
}"#;
        assert_eq!(
            ef_db_sets(context),
            vec![
                ("Product".to_string(), "products".to_string()),
                ("OrderLine".to_string(), "order_lines".to_string()),
            ]
        );
        assert!(csharp_tables(context).is_empty());
        let entity =
            "[Table(\"customers\")]\npublic sealed class Customer { public int Id { get; set; } }";
        assert_eq!(
            csharp_tables(entity).into_iter().collect::<Vec<_>>(),
            vec![("customers".to_string(), "Customer".to_string())]
        );
        let migration = r#"public partial class AddLines : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(name: "OrderLines", columns: table => new { Id = table.Column<int>(type: "INTEGER", nullable: false) });
        migrationBuilder.AddForeignKey(name: "FK_x", table: "OrderLines", column: "ProductId", principalTable: "Products", principalColumn: "Id");
    }
}"#;
        assert_eq!(
            csharp_tables(migration).into_keys().collect::<Vec<_>>(),
            vec!["orderlines", "products"]
        );
        let snapshot = "partial class ShopContextModelSnapshot : ModelSnapshot\n{\n    protected override void BuildModel(ModelBuilder modelBuilder)\n    {\n        modelBuilder.Entity(\"Shop.Product\", b => { b.ToTable(\"Products\"); });\n    }\n}";
        assert_eq!(
            csharp_tables(snapshot).into_keys().collect::<Vec<_>>(),
            vec!["products"]
        );
    }
}
