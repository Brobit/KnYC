using Notes.Api.Domain;

namespace Notes.Api.Storage;

/// <summary>Where notes are kept.</summary>
public interface INoteStore
{
    IReadOnlyList<Note> All();
    Note? Find(int id);
    Note Add(NoteInput input, DateTimeOffset createdAt);
    Note? Replace(int id, NoteInput input);
    bool Remove(int id);
}
