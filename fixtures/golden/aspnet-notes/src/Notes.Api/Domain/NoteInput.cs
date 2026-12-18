namespace Notes.Api.Domain;

/// <summary>What a client sends to create or replace a note.</summary>
public record NoteInput(string? Title, string? Body, List<string>? Tags)
{
    /// <summary>
    /// The input with its title trimmed, its tags trimmed, lower-cased and without duplicates.
    /// Throws when the title is empty or longer than <paramref name="maxTitleLength"/>.
    /// </summary>
    public NoteInput Normalized(int maxTitleLength)
    {
        var title = Title?.Trim() ?? "";
        if (title.Length == 0)
        {
            throw new NoteValidationException("title is required");
        }
        if (title.Length > maxTitleLength)
        {
            throw new NoteValidationException($"title is longer than {maxTitleLength} characters");
        }
        var tags = (Tags ?? [])
            .Select(t => t.Trim().ToLowerInvariant())
            .Where(t => t.Length > 0)
            .Distinct()
            .ToList();
        return new NoteInput(title, Body ?? "", tags);
    }
}
