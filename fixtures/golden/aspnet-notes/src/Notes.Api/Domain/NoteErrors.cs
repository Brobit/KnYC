namespace Notes.Api.Domain;

/// <summary>A note that doesn't exist: answered with 404.</summary>
public class NoteNotFoundException(int id) : Exception($"note {id} not found")
{
    public int Id { get; } = id;
}

/// <summary>Input that breaks a rule: answered with 400.</summary>
public class NoteValidationException(string message) : Exception(message);
