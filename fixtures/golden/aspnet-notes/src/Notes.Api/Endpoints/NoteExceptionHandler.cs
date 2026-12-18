using Microsoft.AspNetCore.Diagnostics;
using Notes.Api.Domain;

namespace Notes.Api.Endpoints;

/// <summary>Turns the notes' exceptions into problem details: 404 and 400.</summary>
public sealed class NoteExceptionHandler : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext context, Exception exception, CancellationToken cancellationToken)
    {
        var status = exception switch
        {
            NoteNotFoundException => StatusCodes.Status404NotFound,
            NoteValidationException => StatusCodes.Status400BadRequest,
            _ => 0,
        };
        if (status == 0)
        {
            return false;
        }
        context.Response.StatusCode = status;
        await context.Response.WriteAsJsonAsync(new { error = exception.Message }, cancellationToken);
        return true;
    }
}
