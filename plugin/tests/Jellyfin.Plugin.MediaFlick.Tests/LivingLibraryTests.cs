using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class LivingLibraryTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 20, 12, 0, 0, TimeSpan.Zero);

    private readonly FakeArr _arr = new();
    private readonly ManualTime _time = new(Now);
    private readonly LivingLibraryService _service;

    public LivingLibraryTests()
    {
        _service = new LivingLibraryService(_arr, NullLogger<LivingLibraryService>.Instance, _time);
    }

    private static JsonObject RadarrRecord(
        int id,
        int tmdbId,
        string status = "downloading",
        string trackedState = "downloading",
        string trackedStatus = "ok",
        long size = 4_000_000_000,
        long sizeleft = 1_040_000_000,
        string? timeleft = "00:03:05")
        => new()
        {
            ["id"] = id,
            ["movieId"] = 40 + id,
            ["movie"] = new JsonObject
            {
                ["title"] = "Arrival Movie",
                ["tmdbId"] = tmdbId,
                ["images"] = new JsonArray(new JsonObject
                {
                    ["coverType"] = "poster",
                    ["remoteUrl"] = "https://image.tmdb.org/t/p/original/poster.jpg"
                })
            },
            ["quality"] = new JsonObject
            {
                ["quality"] = new JsonObject { ["id"] = 7, ["name"] = "Bluray-1080p" },
                ["revision"] = new JsonObject { ["version"] = 1 }
            },
            ["size"] = size,
            ["sizeleft"] = sizeleft,
            ["timeleft"] = timeleft,
            ["title"] = "Arrival.Movie.2026.1080p.BluRay.x264-SECRETGROUP",
            ["status"] = status,
            ["trackedDownloadStatus"] = trackedStatus,
            ["trackedDownloadState"] = trackedState,
            ["statusMessages"] = new JsonArray(new JsonObject
            {
                ["title"] = "Arrival.Movie.2026.1080p.BluRay.x264-SECRETGROUP",
                ["messages"] = new JsonArray("Found 2 files under /downloads/private/path")
            }),
            ["errorMessage"] = "tracker said: unregistered torrent",
            ["downloadId"] = "SECRETHASH0123456789",
            ["protocol"] = "torrent",
            ["downloadClient"] = "PrivateQbit",
            ["indexer"] = "SecretTracker",
            ["outputPath"] = "/downloads/private/path"
        };

    private static JsonObject SonarrRecord(
        int id,
        int season,
        int episode,
        string status = "downloading",
        string trackedState = "downloading",
        string trackedStatus = "ok",
        int tvdbId = 81189,
        string? timeleft = "1.02:03:04")
        => new()
        {
            ["id"] = id,
            ["seriesId"] = 7,
            ["episodeId"] = 700 + id,
            ["seasonNumber"] = season,
            ["series"] = new JsonObject
            {
                ["title"] = "Arrival Series",
                ["tvdbId"] = tvdbId,
                ["tmdbId"] = 1396
            },
            ["episode"] = new JsonObject
            {
                ["seasonNumber"] = season,
                ["episodeNumber"] = episode,
                ["title"] = $"Episode {episode}",
                ["hasFile"] = false
            },
            ["quality"] = new JsonObject
            {
                ["quality"] = new JsonObject { ["id"] = 3, ["name"] = "WEBDL-1080p" }
            },
            ["size"] = 1000,
            ["sizeleft"] = 250,
            ["timeleft"] = timeleft,
            ["title"] = "Arrival.Series.S01E02.1080p.WEB-DL-SECRETGROUP",
            ["status"] = status,
            ["trackedDownloadStatus"] = trackedStatus,
            ["trackedDownloadState"] = trackedState,
            ["statusMessages"] = new JsonArray(),
            ["downloadClient"] = "PrivateSab",
            ["indexer"] = "SecretUsenet",
            ["outputPath"] = "/downloads/sonarr/private"
        };

    private static JsonObject Page(params JsonObject[] records)
        => new()
        {
            ["page"] = 1,
            ["pageSize"] = 100,
            ["totalRecords"] = records.Length,
            ["records"] = new JsonArray(records.Select(static record => (JsonNode)record).ToArray())
        };

    [Theory]
    [InlineData("downloading", "downloading", "ok", "downloading", null)]
    [InlineData("paused", "downloading", "ok", "queued", null)]
    [InlineData("queued", "downloading", "ok", "queued", null)]
    [InlineData("delay", "downloading", "ok", "queued", null)]
    [InlineData("warning", "downloading", "warning", "stalled", "Download stalled")]
    [InlineData("completed", "importPending", "ok", "importing", "Waiting for import")]
    [InlineData("completed", "importPending", "warning", "warning", "Import needs review")]
    [InlineData("completed", "importPending", "error", "warning", "Import needs review")]
    [InlineData("completed", "importing", "ok", "importing", "Waiting for import")]
    [InlineData("completed", "importBlocked", "warning", "warning", "Import needs review")]
    [InlineData("failed", "failedPending", "error", "warning", "Download failed")]
    [InlineData("completed", "downloading", "ok", "importing", "Waiting for import")]
    public void QueueStatesMapToTheClosedSet(
        string status,
        string trackedState,
        string trackedStatus,
        string expected,
        string? hint)
    {
        var arrival = LivingQueue.Parse("radarr", RadarrRecord(1, 603, status, trackedState, trackedStatus));

        Assert.NotNull(arrival);
        Assert.Equal(expected, arrival.Status);
        Assert.Equal(hint, arrival.StatusHint);
    }

    [Theory]
    [InlineData("imported")]
    [InlineData("ignored")]
    public void FinishedQueueRecordsAreNotArrivals(string trackedState)
        => Assert.Null(LivingQueue.Parse("radarr", RadarrRecord(1, 603, "completed", trackedState)));

    [Theory]
    [InlineData("00:03:05", 185L)]
    [InlineData("1.02:03:04", 93_784L)]
    [InlineData("00:00:09.9000000", 9L)]
    [InlineData("12:00:00", 43_200L)]
    [InlineData("-00:01:00", null)]
    [InlineData("soon", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void TimeLeftParsesSonarrAndRadarrTimeSpans(string? timeleft, long? expected)
        => Assert.Equal(expected, LivingQueue.EtaSeconds(timeleft));

    [Theory]
    [InlineData(4_000L, 1_040L, 0.74)]
    [InlineData(4_000L, 0L, 1.0)]
    [InlineData(4_000L, 9_000L, 0.0)]
    [InlineData(0L, 0L, 0.0)]
    [InlineData(-5L, 0L, 0.0)]
    public void ProgressIsClampedToZeroThroughOne(long size, long sizeleft, double expected)
    {
        var arrival = LivingQueue.Parse("radarr", RadarrRecord(1, 603, size: size, sizeleft: sizeleft));

        Assert.NotNull(arrival);
        Assert.Equal(expected, arrival.Progress, 6);
    }

    [Fact]
    public void ArrivalsCarryTitlesIdsQualityAndPosterFromTheTrackedMedia()
    {
        var movie = LivingQueue.Parse("radarr", RadarrRecord(5, 603));
        var episode = LivingQueue.Parse("sonarr", SonarrRecord(6, 1, 2));

        Assert.NotNull(movie);
        Assert.Equal("radarr:movie:603", movie.Id);
        Assert.Equal("movie", movie.Kind);
        Assert.Equal("Arrival Movie", movie.Title);
        Assert.Equal(603, movie.TmdbId);
        Assert.Equal("Bluray-1080p", movie.Quality);
        Assert.Equal(185L, movie.EtaSeconds);
        Assert.Equal("/poster.jpg", movie.PosterPath);
        Assert.NotNull(episode);
        Assert.Equal("sonarr:ep:81189:s1:e2", episode.Id);
        Assert.Equal("episode", episode.Kind);
        Assert.Equal("Episode 2", episode.Title);
        Assert.Equal("Arrival Series", episode.SeriesTitle);
        Assert.Equal(1, episode.SeasonNumber);
        Assert.Equal(2, episode.EpisodeNumber);
        Assert.Equal(81189, episode.TvdbId);
        Assert.Equal(1396, episode.TmdbId);
        Assert.Equal("WEBDL-1080p", episode.Quality);
        Assert.Equal(0.75, episode.Progress, 6);
    }

    [Fact]
    public void ArrivalsWithoutStableMediaIdsFallBackToTheQueueId()
    {
        var movie = RadarrRecord(11, 603);
        movie["movie"]!.AsObject().Remove("tmdbId");
        var episode = SonarrRecord(12, 1, 2);
        episode["series"]!.AsObject().Remove("tvdbId");

        Assert.Equal("radarr:q:11", LivingQueue.Parse("radarr", movie)?.Id);
        Assert.Equal("sonarr:q:12", LivingQueue.Parse("sonarr", episode)?.Id);
    }

    [Fact]
    public async Task ArrivalsNeverCarryReleaseOrDownloadClientText()
    {
        _arr.Configure("radarr", "sonarr");
        var warning = RadarrRecord(2, 604, "warning", "importBlocked", "warning");
        _arr.Handle("radarr", "api/v3/queue", _ => Page(RadarrRecord(1, 603), warning));
        _arr.Handle("sonarr", "api/v3/queue", _ => Page(SonarrRecord(3, 1, 2)));

        var response = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        var json = JsonSerializer.Serialize(response, CompanionJson.CamelCase);

        Assert.Equal(3, response.Items.Count);
        foreach (var secret in new[]
        {
            "SECRETGROUP", "SecretTracker", "SecretUsenet", "PrivateQbit", "PrivateSab",
            "/downloads", "SECRETHASH", "unregistered", "Found 2 files", "torrent"
        })
        {
            Assert.DoesNotContain(secret, json, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task ArrivalsQueryBothQueuesWithTheDocumentedFilters()
    {
        _arr.Configure("radarr", "sonarr");
        _arr.Handle("radarr", "api/v3/queue", _ => Page());
        _arr.Handle("sonarr", "api/v3/queue", _ => Page());

        await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.Contains(
            ("radarr", "api/v3/queue?page=1&pageSize=100&includeUnknownMovieItems=false&includeMovie=true"),
            _arr.Calls);
        Assert.Contains(
            ("sonarr", "api/v3/queue?page=1&pageSize=100&includeUnknownSeriesItems=false&includeSeries=true&includeEpisode=true"),
            _arr.Calls);
    }

    [Fact]
    public async Task DuplicateQueueRecordsCollapseToOneArrival()
    {
        _arr.Configure("radarr", "sonarr");
        _arr.Handle("radarr", "api/v3/queue", _ => Page(RadarrRecord(1, 603), RadarrRecord(2, 603)));
        _arr.Handle("sonarr", "api/v3/queue", _ => Page(SonarrRecord(3, 1, 2), SonarrRecord(4, 1, 2), SonarrRecord(5, 1, 3)));

        var response = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.Equal(
            ["radarr:movie:603", "sonarr:ep:81189:s1:e2", "sonarr:ep:81189:s1:e3"],
            response.Items.Select(static item => item.Id).Order(StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public async Task OneFailingServiceKeepsTheOtherServicesArrivals()
    {
        _arr.Configure("radarr", "sonarr");
        _arr.Fail("radarr", ServiceFailure.Unreachable);
        _arr.Handle("sonarr", "api/v3/queue", _ => Page(SonarrRecord(3, 1, 2)));

        var response = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.Equal(["sonarr:ep:81189:s1:e2"], response.Items.Select(static item => item.Id).ToArray());
        Assert.False(response.Sources["radarr"].Available);
        Assert.Equal("unreachable", response.Sources["radarr"].Error);
        Assert.True(response.Sources["sonarr"].Available);
        Assert.Null(response.Sources["sonarr"].Error);
    }

    [Fact]
    public async Task AFailedServiceIsSkippedForAMinuteThenRetried()
    {
        _arr.Configure("radarr", "sonarr");
        _arr.Fail("radarr", ServiceFailure.Timeout);
        _arr.Handle("sonarr", "api/v3/queue", _ => Page());
        await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        _time.Advance(LivingLibraryService.ArrivalsLifetime + TimeSpan.FromSeconds(1));
        var skipped = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        Assert.Equal(1, _arr.CallsTo("radarr"));
        Assert.False(skipped.Sources["radarr"].Available);

        _arr.Handle("radarr", "api/v3/queue", _ => Page(RadarrRecord(1, 603)));
        _time.Advance(LivingLibraryService.OutageBackoff);
        var recovered = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        Assert.Equal(2, _arr.CallsTo("radarr"));
        Assert.True(recovered.Sources["radarr"].Available);
        Assert.Contains(recovered.Items, static item => item.Id == "radarr:movie:603");
    }

    [Fact]
    public async Task ArrivalsAreCachedForTenSecondsAndSharedByConcurrentCallers()
    {
        _arr.Configure("radarr", "sonarr");
        _arr.Delay = TimeSpan.FromMilliseconds(50);
        _arr.Handle("radarr", "api/v3/queue", _ => Page(RadarrRecord(1, 603)));
        _arr.Handle("sonarr", "api/v3/queue", _ => Page());

        await Task.WhenAll(Enumerable.Range(0, 8)
            .Select(_ => _service.ArrivalsAsync(TestContext.Current.CancellationToken)));
        Assert.Equal(1, _arr.CallsTo("radarr"));

        _time.Advance(TimeSpan.FromSeconds(9));
        await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        Assert.Equal(1, _arr.CallsTo("radarr"));

        _time.Advance(TimeSpan.FromSeconds(2));
        await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        Assert.Equal(2, _arr.CallsTo("radarr"));
    }

    [Fact]
    public async Task UnconfiguredServicesAreReportedWithoutCalls()
    {
        _arr.Configure("sonarr");
        _arr.Handle("sonarr", "api/v3/queue", _ => Page());

        var response = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.Equal(0, _arr.CallsTo("radarr"));
        Assert.False(response.Sources["radarr"].Enabled);
        Assert.True(response.Sources["sonarr"].Enabled);
    }

    private static JsonObject Episode(
        int season,
        int number,
        bool hasFile,
        bool monitored = true,
        string? airDateUtc = "2026-01-01T02:00:00Z")
        => new()
        {
            ["seriesId"] = 7,
            ["seasonNumber"] = season,
            ["episodeNumber"] = number,
            ["title"] = $"Episode {number}",
            ["overview"] = $"Overview {number}",
            ["airDate"] = airDateUtc?[..10],
            ["airDateUtc"] = airDateUtc,
            ["hasFile"] = hasFile,
            ["monitored"] = monitored
        };

    private void SeriesFixture(params JsonObject[] episodes)
    {
        _arr.Configure("sonarr");
        _arr.Handle("sonarr", "api/v3/series", call => new JsonArray(new JsonObject
        {
            ["id"] = 7,
            ["title"] = "Arrival Series",
            ["tvdbId"] = 81189,
            ["tmdbId"] = 1396,
            ["status"] = "continuing",
            ["nextAiring"] = "2026-12-01T02:00:00Z",
            ["seasons"] = new JsonArray(
                new JsonObject { ["seasonNumber"] = 0, ["monitored"] = false },
                new JsonObject { ["seasonNumber"] = 1, ["monitored"] = true },
                new JsonObject { ["seasonNumber"] = 2, ["monitored"] = true })
        }));
        _arr.Handle("sonarr", "api/v3/episode", _ => new JsonArray(episodes.Select(static episode => (JsonNode)episode).ToArray()));
    }

    [Fact]
    public async Task EpisodesAreClassifiedFromFilesArrivalsMonitoringAndAirDates()
    {
        SeriesFixture(
            Episode(0, 1, false),
            Episode(1, 1, true),
            Episode(1, 2, true),
            Episode(1, 3, false),
            Episode(1, 4, false),
            Episode(1, 5, false, monitored: false),
            Episode(2, 1, false, airDateUtc: "2026-12-01T02:00:00Z"),
            Episode(2, 2, false, airDateUtc: null));
        _arr.Handle("sonarr", "api/v3/queue", _ => Page(
            SonarrRecord(1, 1, 2, "downloading"),
            SonarrRecord(2, 1, 3, "completed", "importPending")));

        var response = await _service.SeriesAsync(81189, null, TestContext.Current.CancellationToken);

        Assert.True(response.Tracked);
        Assert.Equal(1396, response.TmdbId);
        Assert.Equal("continuing", response.SeriesStatus);
        Assert.Equal([1, 2], response.Seasons.Select(static season => season.SeasonNumber).ToArray());
        var first = response.Seasons[0];
        Assert.Equal(
            ["available", "available", "importing", "missing", "unmonitored"],
            first.Episodes.Select(static episode => episode.State).ToArray());
        Assert.NotNull(first.Episodes[1].Arrival);
        Assert.Equal("downloading", first.Episodes[1].Arrival!.Status);
        Assert.Equal(5, first.EpisodeCount);
        Assert.Equal(2, first.AvailableCount);
        Assert.Equal(1, first.DownloadingCount);
        Assert.Equal(1, first.MissingCount);
        Assert.Equal(0, first.UpcomingCount);
        var second = response.Seasons[1];
        Assert.Equal(["upcoming", "upcoming"], second.Episodes.Select(static episode => episode.State).ToArray());
        Assert.Equal(2, second.UpcomingCount);
        Assert.Equal(DateTimeOffset.Parse("2026-12-01T02:00:00Z", null), second.NextAirDateUtc);
    }

    [Fact]
    public async Task SeriesLooksUpByTvdbIdOrFallsBackToTheTmdbId()
    {
        SeriesFixture(Episode(1, 1, true));
        _arr.Handle("sonarr", "api/v3/queue", _ => Page());

        var byTvdb = await _service.SeriesAsync(81189, null, TestContext.Current.CancellationToken);
        var byTmdb = await _service.SeriesAsync(null, 1396, TestContext.Current.CancellationToken);
        var unknown = await _service.SeriesAsync(null, 99, TestContext.Current.CancellationToken);

        Assert.Contains(("sonarr", "api/v3/series?tvdbId=81189"), _arr.Calls);
        Assert.Contains(("sonarr", "api/v3/series"), _arr.Calls);
        Assert.Contains(("sonarr", "api/v3/episode?seriesId=7"), _arr.Calls);
        Assert.True(byTvdb.Tracked);
        Assert.True(byTmdb.Tracked);
        Assert.Equal(81189, byTmdb.TvdbId);
        Assert.False(unknown.Tracked);
        Assert.Empty(unknown.Seasons);
    }

    [Fact]
    public async Task SeriesStatusesListEverySonarrSeriesWithItsNextAiring()
    {
        _arr.Configure("sonarr");
        _arr.Handle("sonarr", "api/v3/series", _ => new JsonArray(
            new JsonObject { ["id"] = 7, ["tvdbId"] = 455755, ["tmdbId"] = 288673, ["status"] = "continuing", ["path"] = "/tv/Carrie" },
            new JsonObject { ["id"] = 8, ["tvdbId"] = 81189, ["status"] = "ended" },
            new JsonObject { ["id"] = 9, ["tvdbId"] = 5 },
            new JsonObject { ["id"] = 10, ["status"] = "ended" }));
        static JsonObject Airing(int seriesId, int season, string? airDateUtc, bool monitored = true)
            => new() { ["seriesId"] = seriesId, ["seasonNumber"] = season, ["airDateUtc"] = airDateUtc, ["monitored"] = monitored };
        _arr.Handle("sonarr", "api/v3/calendar", _ => new JsonArray(
            Airing(7, 2, "2026-11-20T11:59:59Z"),
            Airing(7, 0, "2026-11-21T02:00:00Z"),
            Airing(7, 2, "2026-12-05T02:00:00Z"),
            Airing(7, 2, "2026-11-28T02:00:00Z", monitored: false),
            Airing(7, 2, null),
            Airing(99, 1, "2026-11-21T02:00:00Z")));

        var response = await _service.SeriesStatusesAsync(TestContext.Current.CancellationToken);
        await _service.SeriesStatusesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(
            [
                new LivingSeriesStatus(455755, 288673, "continuing", new DateTimeOffset(2026, 11, 28, 2, 0, 0, TimeSpan.Zero), null),
                new LivingSeriesStatus(81189, null, "ended", null, null),
            ],
            response.Items);
        Assert.Equal([("sonarr", "api/v3/series"), ("sonarr", "api/v3/calendar?start=2026-11-20&end=2027-11-20&unmonitored=true")], _arr.Calls.ToArray());
    }

    [Fact]
    public async Task SeriesStatusesNameTheFirstSeasonAfterTheNewestOneWithFiles()
    {
        static JsonObject Season(int number, int files, bool monitored = false)
            => new()
            {
                ["seasonNumber"] = number,
                ["monitored"] = monitored,
                ["statistics"] = new JsonObject { ["episodeFileCount"] = files, ["totalEpisodeCount"] = 8 },
            };
        static JsonObject Series(int id, string status, bool monitored, params JsonNode[] seasons)
            => new()
            {
                ["id"] = id,
                ["tvdbId"] = id,
                ["status"] = status,
                ["monitored"] = monitored,
                ["seasons"] = new JsonArray(seasons),
            };
        static JsonObject Episode(int season, int number, string? airDateUtc)
            => new() { ["seasonNumber"] = season, ["episodeNumber"] = number, ["airDateUtc"] = airDateUtc };
        static JsonObject Airing(int seriesId, int season, int number, string airDateUtc)
        {
            var airing = Episode(season, number, airDateUtc);
            airing["seriesId"] = seriesId;
            return airing;
        }

        _arr.Configure("sonarr");
        _arr.Handle("sonarr", "api/v3/series", _ => new JsonArray(
            Series(1, "continuing", true, Season(0, 2), Season(1, 10), Season(2, 0)),
            Series(2, "continuing", true, Season(1, 10), Season(2, 0, monitored: true)),
            Series(3, "continuing", false, Season(1, 10), Season(2, 0, monitored: true)),
            Series(4, "continuing", true, Season(1, 9), Season(2, 0), Season(3, 0)),
            Series(5, "continuing", true, Season(1, 0), Season(27, 0), Season(28, 7)),
            Series(6, "ended", true, Season(1, 10), Season(2, 0)),
            Series(7, "continuing", true, Season(0, 3), Season(1, 0)),
            Series(8, "continuing", true, Season(1, 3), Season(2, 0))));
        _arr.Handle("sonarr", "api/v3/calendar", _ => new JsonArray(
            Airing(1, 2, 2, "2027-02-25T08:00:00Z"),
            Airing(1, 2, 1, "2027-02-24T08:00:00Z"),
            Airing(4, 2, 7, "2026-11-25T08:00:00Z")));
        _arr.Handle("sonarr", "api/v3/episode", query => query switch
        {
            _ when query.Contains("seriesId=2", StringComparison.Ordinal) => new JsonArray(Episode(2, 1, null)),
            _ when query.Contains("seriesId=3", StringComparison.Ordinal) => new JsonArray(Episode(2, 1, null)),
            _ when query.Contains("seriesId=4", StringComparison.Ordinal) => new JsonArray(
                Episode(1, 1, "2025-01-01T08:00:00Z"),
                Episode(2, 1, "2026-10-14T08:00:00Z"),
                Episode(2, 7, "2026-11-25T08:00:00Z")),
            _ => throw new GatewayException(StatusCodes.Status502BadGateway, "broken"),
        });

        var response = await _service.SeriesStatusesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(
            [
                new LivingNextSeason(2, new DateTimeOffset(2027, 2, 24, 8, 0, 0, TimeSpan.Zero), false),
                new LivingNextSeason(2, null, true),
                new LivingNextSeason(2, null, false),
                new LivingNextSeason(2, new DateTimeOffset(2026, 10, 14, 8, 0, 0, TimeSpan.Zero), false),
                null,
                null,
                null,
                null,
            ],
            response.Items.Select(static item => item.NextSeason));
        Assert.Equal(
            [2, 3, 4, 8],
            _arr.Calls
                .Where(static call => call.Path.StartsWith("api/v3/episode", StringComparison.Ordinal))
                .Select(static call => int.Parse(call.Path.Split('=')[1], System.Globalization.CultureInfo.InvariantCulture))
                .Order());
    }

    [Fact]
    public async Task WithoutSonarrThereAreNoSeriesStatuses()
    {
        _arr.Configure("radarr");

        Assert.Empty((await _service.SeriesStatusesAsync(TestContext.Current.CancellationToken)).Items);
        Assert.Empty(_arr.Calls);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(0, null)]
    [InlineData(null, -1)]
    public async Task SeriesNeedsAPositiveId(int? tvdbId, int? tmdbId)
    {
        var error = await Assert.ThrowsAsync<GatewayException>(
            () => _service.SeriesAsync(tvdbId, tmdbId, TestContext.Current.CancellationToken));
        Assert.Equal(StatusCodes.Status400BadRequest, error.StatusCode);
    }

    [Fact]
    public async Task MovieCarriesReleaseFactsAndItsArrival()
    {
        _arr.Configure("radarr");
        _arr.Handle("radarr", "api/v3/movie", _ => new JsonArray(new JsonObject
        {
            ["title"] = "Arrival Movie",
            ["tmdbId"] = 603,
            ["monitored"] = true,
            ["hasFile"] = false,
            ["status"] = "released",
            ["inCinemas"] = "2026-03-01T00:00:00Z",
            ["digitalRelease"] = "2026-06-01T00:00:00Z",
            ["physicalRelease"] = null
        }));
        _arr.Handle("radarr", "api/v3/queue", _ => Page(RadarrRecord(1, 603)));

        var movie = await _service.MovieAsync(603, TestContext.Current.CancellationToken);

        Assert.Contains(("radarr", "api/v3/movie?tmdbId=603&excludeLocalCovers=true"), _arr.Calls);
        Assert.True(movie.Tracked);
        Assert.True(movie.Monitored);
        Assert.False(movie.HasFile);
        Assert.Equal("released", movie.ReleaseStatus);
        Assert.Equal("2026-03-01", movie.InCinemas);
        Assert.Equal("2026-06-01", movie.DigitalRelease);
        Assert.Null(movie.PhysicalRelease);
        Assert.Equal("radarr:movie:603", movie.Arrival?.Id);
    }

    [Fact]
    public async Task MovieLookupsAreCachedForAMinute()
    {
        _arr.Configure("radarr");
        _arr.Handle("radarr", "api/v3/movie", _ => new JsonArray());
        _arr.Handle("radarr", "api/v3/queue", _ => Page());

        var first = await _service.MovieAsync(603, TestContext.Current.CancellationToken);
        await _service.MovieAsync(603, TestContext.Current.CancellationToken);
        Assert.False(first.Tracked);
        Assert.Single(_arr.Calls, static call => call.Path.StartsWith("api/v3/movie?", StringComparison.Ordinal));

        _time.Advance(LivingLibraryService.DetailLifetime);
        await _service.MovieAsync(603, TestContext.Current.CancellationToken);
        Assert.Equal(2, _arr.Calls.Count(static call => call.Path.StartsWith("api/v3/movie?", StringComparison.Ordinal)));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0)]
    [InlineData(-603)]
    public async Task MovieNeedsAPositiveTmdbId(int? tmdbId)
    {
        var error = await Assert.ThrowsAsync<GatewayException>(
            () => _service.MovieAsync(tmdbId, TestContext.Current.CancellationToken));
        Assert.Equal(StatusCodes.Status400BadRequest, error.StatusCode);
    }

    [Fact]
    public async Task ASlowSeriesIndexDoesNotTakeTheQueueOffline()
    {
        _arr.Configure("sonarr");
        _arr.FailRoute("sonarr", "api/v3/series", ServiceFailure.Timeout);
        _arr.Handle("sonarr", "api/v3/queue", _ => Page(SonarrRecord(3, 1, 2)));

        var error = await Assert.ThrowsAsync<GatewayException>(
            () => _service.SeriesAsync(null, 1396, TestContext.Current.CancellationToken));
        var arrivals = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.Equal(ServiceFailure.Timeout, error.Failure);
        Assert.True(arrivals.Sources["sonarr"].Available);
        Assert.Equal(["sonarr:ep:81189:s1:e2"], arrivals.Items.Select(static item => item.Id).ToArray());
    }

    [Theory]
    [InlineData(150, 2, false)]
    [InlineData(350, 3, true)]
    public async Task QueuesArePagedUpToThreePagesAndReportTruncation(int total, int pages, bool truncated)
    {
        _arr.Configure("radarr");
        _arr.Handle("radarr", "api/v3/queue", path =>
        {
            var page = int.Parse(path.Split("page=")[1].Split('&')[0], System.Globalization.CultureInfo.InvariantCulture);
            var count = Math.Clamp(total - ((page - 1) * 100), 0, 100);
            var answer = Page(Enumerable.Range(0, count).Select(index => RadarrRecord((page * 1000) + index, (page * 1000) + index)).ToArray());
            answer["totalRecords"] = total;
            return answer;
        });

        var response = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.Equal(pages, _arr.CallsTo("radarr"));
        Assert.Equal(Math.Min(total, 300), response.Items.Count);
        Assert.Equal(truncated, response.Sources["radarr"].Truncated);
    }

    [Fact]
    public async Task AFailingQueueServesItsLastArrivalsMarkedStale()
    {
        _arr.Configure("radarr");
        _arr.Handle("radarr", "api/v3/queue", _ => Page(RadarrRecord(1, 603)));
        var good = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        Assert.False(good.Sources["radarr"].Stale);

        _arr.Fail("radarr", ServiceFailure.Unreachable);
        _time.Advance(LivingLibraryService.ArrivalsLifetime);
        var stale = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);

        Assert.True(stale.Sources["radarr"].Stale);
        Assert.False(stale.Sources["radarr"].Available);
        Assert.Equal(good.Sources["radarr"].RefreshedAt, stale.Sources["radarr"].RefreshedAt);
        Assert.Equal(["radarr:movie:603"], stale.Items.Select(static item => item.Id).ToArray());

        _time.Advance(LivingLibraryService.StaleLimit);
        var expired = await _service.ArrivalsAsync(TestContext.Current.CancellationToken);
        Assert.Empty(expired.Items);
        Assert.False(expired.Sources["radarr"].Stale);
    }

    [Fact]
    public void LivingLibraryIsAdvertisedOnlyWithSonarrOrRadarr()
    {
        static ServiceConfiguration Service(bool enabled)
            => new() { Enabled = enabled, BaseUrl = "http://arr.local:8989", ApiKey = enabled ? "key" : string.Empty };

        Assert.DoesNotContain(
            CompanionFeature.LivingLibraryV1,
            InfoController.Capabilities(Connections.Reading(new PluginConfiguration { Seerr = Service(true) }), false, true));
        Assert.Contains(
            CompanionFeature.LivingLibraryV1,
            InfoController.Capabilities(Connections.Reading(new PluginConfiguration { Sonarr = Service(true) }), false, true));
        Assert.Contains(
            CompanionFeature.LivingLibraryV1,
            InfoController.Capabilities(Connections.Reading(new PluginConfiguration { Radarr = Service(true) }), false, true));
        Assert.DoesNotContain(
            CompanionFeature.LivingSeriesStatusesV1,
            InfoController.Capabilities(Connections.Reading(new PluginConfiguration { Radarr = Service(true) }), false, true));
    }

    private sealed class FakeArr : IArrTransport
    {
        private readonly ConcurrentDictionary<(string Service, string Route), Func<string, JsonNode?>> _handlers = new();
        private readonly ConcurrentDictionary<string, ServiceFailure> _failures = new(StringComparer.Ordinal);
        private readonly ConcurrentDictionary<(string Service, string Route), ServiceFailure> _routeFailures = new();
        private readonly ConcurrentQueue<(string Service, string Path)> _calls = new();
        private readonly HashSet<string> _configured = new(StringComparer.Ordinal);

        public TimeSpan Delay { get; set; }

        public IReadOnlyList<(string Service, string Path)> Calls => _calls.ToArray();

        public int CallsTo(string service) => _calls.Count(call => call.Service == service);

        public void Configure(params string[] services) => _configured.UnionWith(services);

        public void Handle(string service, string route, Func<string, JsonNode?> handler)
        {
            _failures.TryRemove(service, out _);
            _handlers[(service, route)] = handler;
        }

        public void Fail(string service, ServiceFailure failure) => _failures[service] = failure;

        public void FailRoute(string service, string route, ServiceFailure failure) => _routeFailures[(service, route)] = failure;

        public bool IsConfigured(string service) => _configured.Contains(service);

        public async Task<JsonNode?> SendAsync(string service, string path, CancellationToken cancellationToken)
        {
            _calls.Enqueue((service, path));
            if (Delay > TimeSpan.Zero)
            {
                await Task.Delay(Delay, cancellationToken);
            }

            if (_failures.TryGetValue(service, out var failure)
                || _routeFailures.TryGetValue((service, path.Split('?')[0]), out failure))
            {
                throw new GatewayException(StatusCodes.Status502BadGateway, "upstream failed", failure);
            }

            return _handlers.TryGetValue((service, path.Split('?')[0]), out var handler)
                ? handler(path)
                : throw new GatewayException(StatusCodes.Status404NotFound, "no route", ServiceFailure.RequestFailed);
        }

        public Task UpdateSeriesAsync(JsonObject series, CancellationToken cancellationToken)
            => throw new InvalidOperationException("the living library never changes Sonarr");
    }
}
