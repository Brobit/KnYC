using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Notes.Api.Domain;

namespace Notes.Api.Tests;

public class NotesApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task Health_answers_ok()
    {
        var response = await factory.CreateClient().GetAsync("/health");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Post_creates_a_note_and_get_reads_it_back()
    {
        var client = factory.CreateClient();

        var created = await client.PostAsJsonAsync("/notes", new { title = "Read", tags = new[] { "Home" } });
        var note = await created.Content.ReadFromJsonAsync<Note>();

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        Assert.Equal($"/notes/{note!.Id}", created.Headers.Location?.ToString());
        var read = await client.GetFromJsonAsync<Note>($"/notes/{note.Id}");
        Assert.Equal(["home"], read!.Tags);
    }

    [Fact]
    public async Task Errors_are_404_and_400()
    {
        var client = factory.CreateClient();

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/notes/999")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/notes", new { title = " " })).StatusCode);
    }
}
