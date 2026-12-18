namespace Notes.Api.Settings;

/// <summary>The "Notes" section of the configuration (appsettings.json, NOTES__MAXTITLELENGTH…).</summary>
public class NotesOptions
{
    public const string Section = "Notes";

    public int MaxTitleLength { get; set; } = 100;
}
