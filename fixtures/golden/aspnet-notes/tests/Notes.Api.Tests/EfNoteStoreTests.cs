using Microsoft.EntityFrameworkCore;
using Notes.Api.Data;
using Notes.Api.Domain;

namespace Notes.Api.Tests;

public sealed class EfNoteStoreTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"notes-{Guid.NewGuid():N}.db");

    private NotesDbContext NewContext()
    {
        var options = new DbContextOptionsBuilder<NotesDbContext>().UseSqlite($"Data Source={_path};Pooling=False").Options;
        var db = new NotesDbContext(options);
        db.Database.Migrate();
        return db;
    }

    public void Dispose() => File.Delete(_path);

    [Fact]
    public void Migrations_create_the_notes_table_with_its_tags()
    {
        using var db = NewContext();

        Assert.Equal(["20261218124818_Initial", "20261218124843_AddNoteTags"], db.Database.GetAppliedMigrations());
    }

    [Fact]
    public void Notes_and_their_tags_are_kept_between_contexts()
    {
        var at = new DateTimeOffset(2026, 12, 18, 9, 0, 0, TimeSpan.Zero);
        using (var db = NewContext())
        {
            new EfNoteStore(db).Add(new NoteInput("Read", "a book", ["home"]), at);
        }

        using var again = NewContext();
        var note = new EfNoteStore(again).Find(1);

        Assert.Equal(("Read", "a book"), (note?.Title, note?.Body));
        Assert.Equal(["home"], note!.Tags);
        Assert.Equal(at, note.CreatedAt);
    }

    [Fact]
    public void Replace_and_remove_answer_for_missing_notes()
    {
        using var db = NewContext();
        var store = new EfNoteStore(db);

        Assert.Null(store.Replace(9, new NoteInput("x", "", null)));
        Assert.False(store.Remove(9));
        var note = store.Add(new NoteInput("Read", "", null), DateTimeOffset.UnixEpoch);
        Assert.Equal("Write", store.Replace(note.Id, new NoteInput("Write", "", null))!.Title);
        Assert.True(store.Remove(note.Id));
        Assert.Empty(store.All());
    }
}
