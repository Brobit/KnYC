namespace Notes.Api.Domain;

/// <summary>A note as it is stored and returned.</summary>
public record Note(int Id, string Title, string Body, IReadOnlyList<string> Tags, DateTimeOffset CreatedAt)
{
    /// <summary>Tags are compared without case: "Work" is "work".</summary>
    public bool HasTag(string tag) => Tags.Any(t => string.Equals(t, tag, StringComparison.OrdinalIgnoreCase));
}
