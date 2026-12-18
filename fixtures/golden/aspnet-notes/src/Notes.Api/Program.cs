using Notes.Api.Endpoints;
using Notes.Api.Services;
using Notes.Api.Settings;
using Notes.Api.Storage;

var builder = WebApplication.CreateBuilder(args);

builder.Services.Configure<NotesOptions>(builder.Configuration.GetSection(NotesOptions.Section));
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<INoteStore, MemoryNoteStore>();
builder.Services.AddScoped<NoteService>();
builder.Services.AddExceptionHandler<NoteExceptionHandler>();
builder.Services.AddProblemDetails();

var app = builder.Build();
app.UseExceptionHandler();
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapNotes();
app.Run();

/// <summary>For the tests' WebApplicationFactory.</summary>
public partial class Program;
