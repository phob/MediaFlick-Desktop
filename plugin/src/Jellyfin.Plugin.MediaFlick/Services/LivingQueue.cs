using System.Globalization;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaFlick.Models;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal static class LivingQueue
{
    public const string Downloading = "downloading";
    public const string Importing = "importing";
    public const string Stalled = "stalled";
    public const string Queued = "queued";
    public const string Warning = "warning";

    public const string WaitingForImport = "Waiting for import";
    public const string ImportNeedsReview = "Import needs review";
    public const string DownloadStalled = "Download stalled";
    public const string DownloadFailed = "Download failed";

    public const int PageSize = 100;
    public const int MaxPages = 3;

    public static string Path(string service, int page)
        => service == "radarr"
            ? string.Create(CultureInfo.InvariantCulture, $"api/v3/queue?page={page}&pageSize={PageSize}&includeUnknownMovieItems=false&includeMovie=true")
            : string.Create(CultureInfo.InvariantCulture, $"api/v3/queue?page={page}&pageSize={PageSize}&includeUnknownSeriesItems=false&includeSeries=true&includeEpisode=true");

    public static IReadOnlyList<JsonObject> Records(JsonNode? page)
        => (page?["records"] as JsonArray)?.OfType<JsonObject>().ToArray() ?? [];

    public static int? TotalRecords(JsonNode? page) => JsonRead.Int32(page as JsonObject, "totalRecords");

    public static IReadOnlyList<LivingArrival> Parse(string service, IEnumerable<JsonObject> records)
    {
        var arrivals = new Dictionary<string, LivingArrival>(StringComparer.Ordinal);
        foreach (var record in records)
        {
            if (Parse(service, record) is not { } arrival)
            {
                continue;
            }

            if (!arrivals.TryGetValue(arrival.Id, out var known) || arrival.Progress > known.Progress)
            {
                arrivals[arrival.Id] = arrival;
            }
        }

        return arrivals.Values.ToArray();
    }

    public static LivingArrival? Parse(string service, JsonObject record)
    {
        if (State(record) is not var (status, hint))
        {
            return null;
        }

        var quality = JsonRead.String((record["quality"] as JsonObject)?["quality"] as JsonObject, "name");
        var progress = Progress(record);
        var eta = EtaSeconds(JsonRead.String(record, "timeleft"));
        var queueId = JsonRead.Int32(record, "id");
        if (service == "radarr")
        {
            var movie = record["movie"] as JsonObject;
            var tmdbId = JsonRead.Int32(movie, "tmdbId") is > 0 and var id ? id : (int?)null;
            return new LivingArrival(
                tmdbId is { } known ? $"radarr:movie:{known}" : $"radarr:q:{queueId}",
                "movie",
                JsonRead.String(movie, "title") ?? "Untitled movie",
                null,
                null,
                null,
                tmdbId,
                null,
                status,
                progress,
                eta,
                quality,
                hint,
                CalendarService.TmdbPosterPath(movie));
        }

        var series = record["series"] as JsonObject;
        var episode = record["episode"] as JsonObject;
        var tvdbId = JsonRead.Int32(series, "tvdbId") is > 0 and var tvdb ? tvdb : (int?)null;
        var season = JsonRead.Int32(episode, "seasonNumber") ?? JsonRead.Int32(record, "seasonNumber");
        var number = JsonRead.Int32(episode, "episodeNumber");
        return new LivingArrival(
            tvdbId is { } knownSeries && season is { } knownSeason && number is { } knownNumber
                ? string.Create(CultureInfo.InvariantCulture, $"sonarr:ep:{knownSeries}:s{knownSeason}:e{knownNumber}")
                : $"sonarr:q:{queueId}",
            "episode",
            JsonRead.String(episode, "title") ?? (number is { } shown ? $"Episode {shown}" : "Untitled episode"),
            JsonRead.String(series, "title"),
            season,
            number,
            JsonRead.Int32(series, "tmdbId") is > 0 and var tmdb ? tmdb : null,
            tvdbId,
            status,
            progress,
            eta,
            quality,
            hint,
            CalendarService.TmdbPosterPath(series));
    }

    public static long? EtaSeconds(string? timeleft)
        => TimeSpan.TryParseExact(timeleft, "c", CultureInfo.InvariantCulture, out var left)
            && left >= TimeSpan.Zero
                ? (long)Math.Floor(left.TotalSeconds)
                : null;

    private static double Progress(JsonObject record)
    {
        var size = JsonRead.Number(record["size"]) ?? 0;
        var left = JsonRead.Number(record["sizeleft"]) ?? size;
        return size > 0 ? Math.Clamp((size - left) / size, 0, 1) : 0;
    }

    private static (string Status, string? Hint)? State(JsonObject record)
    {
        var status = JsonRead.String(record, "status");
        var tracked = JsonRead.String(record, "trackedDownloadState");
        var trackedStatus = JsonRead.String(record, "trackedDownloadStatus");
        return tracked switch
        {
            "imported" or "ignored" => null,
            "importPending" when trackedStatus is "warning" or "error" => (Warning, ImportNeedsReview),
            "importPending" or "importing" => (Importing, WaitingForImport),
            "importBlocked" => (Warning, ImportNeedsReview),
            "failedPending" or "failed" => (Warning, DownloadFailed),
            _ => status switch
            {
                "failed" => (Warning, DownloadFailed),
                "warning" => (Stalled, DownloadStalled),
                "completed" => (Importing, WaitingForImport),
                "downloading" => (Downloading, null),
                _ => (Queued, null)
            }
        };
    }
}
