using System.Globalization;
using System.Text.Json.Nodes;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal sealed record LivingSeriesRecord(
    int Id,
    int? TvdbId,
    int? TmdbId,
    string? Status,
    DateTimeOffset? NextAiring,
    bool Monitored,
    IReadOnlyDictionary<int, bool> SeasonMonitored,
    int NewestSeasonWithFiles);

internal sealed record LivingEpisodeRecord(
    int SeasonNumber,
    int EpisodeNumber,
    string? Title,
    string? Overview,
    string? AirDate,
    DateTimeOffset? AirDateUtc,
    bool Monitored,
    bool HasFile);

internal sealed record LivingAiringRecord(int SeriesId, int SeasonNumber, int? EpisodeNumber, DateTimeOffset AirDateUtc);

internal sealed record LivingMovieRecord(
    bool Monitored,
    bool HasFile,
    string? Status,
    string? InCinemas,
    string? DigitalRelease,
    string? PhysicalRelease);

internal static class LivingRecords
{
    public static IReadOnlyList<LivingSeriesRecord> Series(JsonNode? answer)
        => ((answer as JsonArray)?.OfType<JsonObject>() ?? [])
            .Select(Series)
            .OfType<LivingSeriesRecord>()
            .ToArray();

    public static IReadOnlyList<LivingEpisodeRecord> Episodes(JsonNode? answer)
        => ((answer as JsonArray)?.OfType<JsonObject>() ?? [])
            .Select(Episode)
            .OfType<LivingEpisodeRecord>()
            .ToArray();

    public static IReadOnlyList<LivingAiringRecord> Airings(JsonNode? answer)
        => ((answer as JsonArray)?.OfType<JsonObject>() ?? [])
            .Select(Airing)
            .OfType<LivingAiringRecord>()
            .ToArray();

    public static LivingMovieRecord? Movie(JsonNode? answer, int tmdbId)
        => (answer as JsonArray)?
            .OfType<JsonObject>()
            .Where(movie => JsonRead.Int32(movie, "tmdbId") == tmdbId)
            .Select(static movie => new LivingMovieRecord(
                JsonRead.Bool(movie, "monitored") ?? false,
                JsonRead.Bool(movie, "hasFile") ?? false,
                JsonRead.String(movie, "status"),
                CalendarService.DateValue(movie, "inCinemas"),
                CalendarService.DateValue(movie, "digitalRelease"),
                CalendarService.DateValue(movie, "physicalRelease")))
            .FirstOrDefault();

    public static DateTimeOffset? Utc(JsonObject value, string name)
        => DateTimeOffset.TryParse(
            JsonRead.String(value, name),
            CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal,
            out var parsed)
                ? parsed.ToUniversalTime()
                : null;

    private static LivingSeriesRecord? Series(JsonObject series)
    {
        if (JsonRead.Int32(series, "id") is not { } id)
        {
            return null;
        }

        var seasons = new Dictionary<int, bool>();
        var newestWithFiles = 0;
        foreach (var season in (series["seasons"] as JsonArray)?.OfType<JsonObject>() ?? [])
        {
            if (JsonRead.Int32(season, "seasonNumber") is { } number)
            {
                seasons.TryAdd(number, JsonRead.Bool(season, "monitored") ?? false);
                if (JsonRead.Int32(season["statistics"] as JsonObject, "episodeFileCount") is > 0)
                {
                    newestWithFiles = Math.Max(newestWithFiles, number);
                }
            }
        }

        return new LivingSeriesRecord(
            id,
            JsonRead.Int32(series, "tvdbId"),
            JsonRead.Int32(series, "tmdbId"),
            JsonRead.String(series, "status"),
            Utc(series, "nextAiring"),
            JsonRead.Bool(series, "monitored") ?? true,
            seasons,
            newestWithFiles);
    }

    private static LivingAiringRecord? Airing(JsonObject episode)
        => JsonRead.Int32(episode, "seriesId") is { } seriesId
            && JsonRead.Int32(episode, "seasonNumber") is > 0 and var seasonNumber
            && Utc(episode, "airDateUtc") is { } airDateUtc
                ? new LivingAiringRecord(seriesId, seasonNumber, JsonRead.Int32(episode, "episodeNumber"), airDateUtc)
                : null;

    private static LivingEpisodeRecord? Episode(JsonObject episode)
        => JsonRead.Int32(episode, "seasonNumber") is { } season
            && JsonRead.Int32(episode, "episodeNumber") is { } number
                ? new LivingEpisodeRecord(
                    season,
                    number,
                    JsonRead.String(episode, "title"),
                    JsonRead.String(episode, "overview"),
                    JsonRead.String(episode, "airDate"),
                    Utc(episode, "airDateUtc"),
                    JsonRead.Bool(episode, "monitored") ?? false,
                    JsonRead.Bool(episode, "hasFile") ?? false)
                : null;
}
