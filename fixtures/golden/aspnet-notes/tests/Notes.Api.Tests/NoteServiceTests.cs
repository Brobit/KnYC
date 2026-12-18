using Microsoft.Extensions.Options;
using Notes.Api.Domain;
using Notes.Api.Services;
using Notes.Api.Settings;
using Notes.Api.Storage;

namespace Notes.Api.Tests;

public class NoteServiceTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);

    private static NoteService NewService(int maxTitleLength = 100) =>
        new(new MemoryNoteStore(), new FixedClock(Now), Options.Create(new NotesOptions { MaxTitleLength = maxTitleLength }));

    [Fact]
    public void Create_validates_and_stamps_the_note()
    {
        var service = NewService();

        var note = service.Create(new NoteInput(" Read ", "a book", ["Home"]));

        Assert.Equal("Read", note.Title);
        Assert.Equal(Now, note.CreatedAt);
        Assert.Throws<NoteValidationException>(() => NewService(maxTitleLength: 3).Create(new NoteInput("long", "", null)));
    }

    [Fact]
    public void List_filters_by_tag()
    {
        var service = NewService();
        service.Create(new NoteInput("a", "", ["work"]));
        service.Create(new NoteInput("b", "", ["home"]));

        Assert.Equal(["a"], service.List(" WORK ").Select(n => n.Title));
        Assert.Equal(2, service.List().Count);
    }

    [Fact]
    public void Missing_notes_throw_not_found()
    {
        var service = NewService();

        Assert.Throws<NoteNotFoundException>(() => service.Get(1));
        Assert.Throws<NoteNotFoundException>(() => service.Update(1, new NoteInput("a", "", null)));
        Assert.Throws<NoteNotFoundException>(() => service.Delete(1));
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
