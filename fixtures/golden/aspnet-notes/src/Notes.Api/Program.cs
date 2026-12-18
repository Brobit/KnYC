using Microsoft.EntityFrameworkCore;
using Notes.Api.Data;
using Notes.Api.Endpoints;
using Notes.Api.Services;
using Notes.Api.Settings;
using Notes.Api.Storage;

var builder = WebApplication.CreateBuilder(args);

builder.Services.Configure<NotesOptions>(builder.Configuration.GetSection(NotesOptions.Section));
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddDbContext<NotesDbContext>(options =>
    options.UseSqlite(builder.Configuration.GetConnectionString("Notes") ?? "Data Source=notes.db"));
builder.Services.AddScoped<INoteStore, EfNoteStore>();
builder.Services.AddScoped<NoteService>();
builder.Services.AddExceptionHandler<NoteExceptionHandler>();
builder.Services.AddProblemDetails();

var app = builder.Build();

// The tables follow the migrations: the ones not applied yet are applied at startup.
using (var scope = app.Services.CreateScope())
{
    scope.ServiceProvider.GetRequiredService<NotesDbContext>().Database.Migrate();
}

app.UseExceptionHandler();
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapNotes();
app.Run();

/// <summary>For the tests' WebApplicationFactory.</summary>
public partial class Program;
