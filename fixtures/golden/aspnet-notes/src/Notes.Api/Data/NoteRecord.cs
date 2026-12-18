namespace Notes.Api.Data;

/// <summary>A row of the Notes table.</summary>
public sealed class NoteRecord
{
    public int Id { get; set; }
    public required string Title { get; set; }
    public string Body { get; set; } = "";
    public List<string> Tags { get; set; } = [];
    public DateTimeOffset CreatedAt { get; set; }
}
