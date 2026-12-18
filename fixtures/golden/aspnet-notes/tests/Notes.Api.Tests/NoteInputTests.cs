using Notes.Api.Domain;

namespace Notes.Api.Tests;

public class NoteInputTests
{
    [Fact]
    public void Normalized_trims_and_cleans_the_tags()
    {
        var input = new NoteInput("  Read  ", null, [" Work ", "work", "", "Home"]).Normalized(100);

        Assert.Equal("Read", input.Title);
        Assert.Equal("", input.Body);
        Assert.Equal(["work", "home"], input.Tags);
    }

    [Theory]
    [InlineData("   ")]
    [InlineData("a title that is too long")]
    public void Normalized_refuses_a_bad_title(string title)
    {
        Assert.Throws<NoteValidationException>(() => new NoteInput(title, "", null).Normalized(10));
    }
}
