using Notes.Api.Domain;
using Notes.Api.Services;

namespace Notes.Api.Endpoints;

/// <summary>The /notes routes.</summary>
public static class NoteEndpoints
{
    public static IEndpointRouteBuilder MapNotes(this IEndpointRouteBuilder app)
    {
        var notes = app.MapGroup("/notes");
        notes.MapGet("/", List);
        notes.MapGet("/{id:int}", Get);
        notes.MapPost("/", Create);
        notes.MapPut("/{id:int}", Update);
        notes.MapDelete("/{id:int}", Delete);
        return app;
    }

    private static IResult List(NoteService service, string? tag) => Results.Ok(service.List(tag));

    private static IResult Get(NoteService service, int id) => Results.Ok(service.Get(id));

    private static IResult Create(NoteService service, NoteInput input)
    {
        var note = service.Create(input);
        return Results.Created($"/notes/{note.Id}", note);
    }

    private static IResult Update(NoteService service, int id, NoteInput input) => Results.Ok(service.Update(id, input));

    private static IResult Delete(NoteService service, int id)
    {
        service.Delete(id);
        return Results.NoContent();
    }
}
