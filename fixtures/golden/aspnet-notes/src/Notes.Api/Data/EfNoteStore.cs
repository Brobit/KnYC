using Microsoft.EntityFrameworkCore;
using Notes.Api.Domain;
using Notes.Api.Storage;

namespace Notes.Api.Data;

/// <summary>Notes in the database, through EF Core. One per request.</summary>
public sealed class EfNoteStore(NotesDbContext db) : INoteStore
{
    public IReadOnlyList<Note> All() =>
        db.Notes.AsNoTracking().OrderBy(n => n.Id).AsEnumerable().Select(ToNote).ToList();

    public Note? Find(int id)
    {
        var record = db.Notes.AsNoTracking().FirstOrDefault(n => n.Id == id);
        return record is null ? null : ToNote(record);
    }

    public Note Add(NoteInput input, DateTimeOffset createdAt)
    {
        var record = new NoteRecord { Title = input.Title ?? "", CreatedAt = createdAt };
        Fill(record, input);
        db.Notes.Add(record);
        db.SaveChanges();
        return ToNote(record);
    }

    public Note? Replace(int id, NoteInput input)
    {
        var record = db.Notes.Find(id);
        if (record is null)
        {
            return null;
        }
        Fill(record, input);
        db.SaveChanges();
        return ToNote(record);
    }

    public bool Remove(int id) => db.Notes.Where(n => n.Id == id).ExecuteDelete() > 0;

    private static void Fill(NoteRecord record, NoteInput input)
    {
        record.Title = input.Title ?? "";
        record.Body = input.Body ?? "";
        record.Tags = [.. input.Tags ?? []];
    }

    private static Note ToNote(NoteRecord record) =>
        new(record.Id, record.Title, record.Body, record.Tags, record.CreatedAt);
}
