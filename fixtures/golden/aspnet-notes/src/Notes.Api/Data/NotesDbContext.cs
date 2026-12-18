using Microsoft.EntityFrameworkCore;

namespace Notes.Api.Data;

/// <summary>The notes database: one table, Notes.</summary>
public sealed class NotesDbContext(DbContextOptions<NotesDbContext> options) : DbContext(options)
{
    public DbSet<NoteRecord> Notes => Set<NoteRecord>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<NoteRecord>(note =>
        {
            note.Property(n => n.Title).HasMaxLength(200);
        });
    }
}
