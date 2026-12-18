using Notes.Api.Domain;
using Notes.Api.Storage;

namespace Notes.Api.Tests;

public class MemoryNoteStoreTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Add_gives_ids_from_one()
    {
        var store = new MemoryNoteStore();
        store.Add(new NoteInput("a", "", []), Now);
        var second = store.Add(new NoteInput("b", "", []), Now);

        Assert.Equal(2, second.Id);
        Assert.Equal(["a", "b"], store.All().Select(n => n.Title));
    }

    [Fact]
    public void Replace_keeps_the_creation_time()
    {
        var store = new MemoryNoteStore();
        var note = store.Add(new NoteInput("a", "", []), Now);

        var replaced = store.Replace(note.Id, new NoteInput("b", "body", ["x"]));

        Assert.NotNull(replaced);
        Assert.Equal((1, "b", "body", Now), (replaced.Id, replaced.Title, replaced.Body, replaced.CreatedAt));
        Assert.Equal(["x"], replaced.Tags);
        Assert.Null(store.Replace(9, new NoteInput("c", "", [])));
    }

    [Fact]
    public void Remove_says_whether_the_note_was_there()
    {
        var store = new MemoryNoteStore();
        store.Add(new NoteInput("a", "", []), Now);

        Assert.True(store.Remove(1));
        Assert.False(store.Remove(1));
        Assert.Null(store.Find(1));
    }
}
