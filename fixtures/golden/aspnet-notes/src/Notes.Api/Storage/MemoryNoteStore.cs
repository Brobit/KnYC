using Notes.Api.Domain;

namespace Notes.Api.Storage;

/// <summary>Notes in memory, ids from 1. Safe to share between requests.</summary>
public sealed class MemoryNoteStore : INoteStore
{
    private readonly Lock _lock = new();
    private readonly Dictionary<int, Note> _notes = [];
    private int _nextId = 1;

    public IReadOnlyList<Note> All()
    {
        lock (_lock)
        {
            return _notes.Values.OrderBy(n => n.Id).ToList();
        }
    }

    public Note? Find(int id)
    {
        lock (_lock)
        {
            return _notes.GetValueOrDefault(id);
        }
    }

    public Note Add(NoteInput input, DateTimeOffset createdAt)
    {
        lock (_lock)
        {
            var note = ToNote(_nextId++, input, createdAt);
            _notes[note.Id] = note;
            return note;
        }
    }

    public Note? Replace(int id, NoteInput input)
    {
        lock (_lock)
        {
            if (!_notes.TryGetValue(id, out var old))
            {
                return null;
            }
            var note = ToNote(id, input, old.CreatedAt);
            _notes[id] = note;
            return note;
        }
    }

    public bool Remove(int id)
    {
        lock (_lock)
        {
            return _notes.Remove(id);
        }
    }

    private static Note ToNote(int id, NoteInput input, DateTimeOffset createdAt) =>
        new(id, input.Title ?? "", input.Body ?? "", input.Tags ?? [], createdAt);
}
