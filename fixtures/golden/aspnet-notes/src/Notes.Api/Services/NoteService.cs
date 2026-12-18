using Microsoft.Extensions.Options;
using Notes.Api.Domain;
using Notes.Api.Settings;
using Notes.Api.Storage;

namespace Notes.Api.Services;

/// <summary>The rules of the notes: validation, the creation time, what's missing.</summary>
public class NoteService(INoteStore store, TimeProvider clock, IOptions<NotesOptions> options)
{
    private readonly int _maxTitleLength = options.Value.MaxTitleLength;

    /// <summary>All notes, or the ones with <paramref name="tag"/>.</summary>
    public IReadOnlyList<Note> List(string? tag = null) =>
        string.IsNullOrWhiteSpace(tag) ? store.All() : store.All().Where(n => n.HasTag(tag.Trim())).ToList();

    public Note Get(int id) => store.Find(id) ?? throw new NoteNotFoundException(id);

    public Note Create(NoteInput input) => store.Add(input.Normalized(_maxTitleLength), clock.GetUtcNow());

    public Note Update(int id, NoteInput input) =>
        store.Replace(id, input.Normalized(_maxTitleLength)) ?? throw new NoteNotFoundException(id);

    public void Delete(int id)
    {
        if (!store.Remove(id))
        {
            throw new NoteNotFoundException(id);
        }
    }
}
