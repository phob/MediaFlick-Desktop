using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaFlick.Models;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaFlick.Services;

public sealed class LivingLibraryService
{
    internal static readonly TimeSpan ArrivalsLifetime = TimeSpan.FromSeconds(10);
    internal static readonly TimeSpan DetailLifetime = TimeSpan.FromSeconds(60);
    internal static readonly TimeSpan RequestBudget = TimeSpan.FromSeconds(5);
    internal static readonly TimeSpan SeriesIndexBudget = TimeSpan.FromSeconds(15);
    internal static readonly TimeSpan OutageBackoff = TimeSpan.FromMinutes(1);
    internal static readonly TimeSpan StaleLimit = TimeSpan.FromMinutes(10);
    internal const int DetailCapacity = 500;
    internal const int AiringWindowDays = 365;

    private static readonly string[] Services = ["radarr", "sonarr"];

    private readonly IArrTransport _transport;
    private readonly ILogger<LivingLibraryService> _logger;
    private readonly TimeProvider _time;
    private readonly SemaphoreSlim _arrivalsGate = new(1, 1);
    private readonly ConcurrentDictionary<string, DateTimeOffset> _skipUntil = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, SourceSnapshot> _lastGood = new(StringComparer.Ordinal);
    private readonly BoundedCache<int, IReadOnlyList<LivingEpisodeRecord>> _episodes;
    private readonly BoundedCache<int, LivingMovieRecord?> _movies;
    private readonly BoundedCache<string, IReadOnlyList<LivingSeriesRecord>> _allSeries;
    private readonly BoundedCache<string, IReadOnlyList<LivingAiringRecord>> _airings;
    private volatile ArrivalsSnapshot? _arrivals;

    internal LivingLibraryService(
        IArrTransport transport,
        ILogger<LivingLibraryService> logger,
        TimeProvider? timeProvider = null)
    {
        _transport = transport;
        _logger = logger;
        _time = timeProvider ?? TimeProvider.System;
        _episodes = new BoundedCache<int, IReadOnlyList<LivingEpisodeRecord>>(DetailCapacity, DetailLifetime, _time);
        _movies = new BoundedCache<int, LivingMovieRecord?>(DetailCapacity, DetailLifetime, _time);
        _allSeries = new BoundedCache<string, IReadOnlyList<LivingSeriesRecord>>(1, DetailLifetime, _time, StringComparer.Ordinal);
        _airings = new BoundedCache<string, IReadOnlyList<LivingAiringRecord>>(1, DetailLifetime, _time, StringComparer.Ordinal);
    }

    public async Task<LivingArrivalsResponse> ArrivalsAsync(CancellationToken cancellationToken)
    {
        if (FreshArrivals() is { } fresh)
        {
            return fresh;
        }

        await _arrivalsGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (FreshArrivals() is { } shared)
            {
                return shared;
            }

            var sources = await Task.WhenAll(Services.Select(service => QueueAsync(service, cancellationToken)))
                .ConfigureAwait(false);
            var now = _time.GetUtcNow();
            var response = new LivingArrivalsResponse(
                sources.SelectMany(static source => source.Items).ToArray(),
                now,
                sources.ToDictionary(static source => source.Service, static source => source.Status, StringComparer.Ordinal));
            _arrivals = new ArrivalsSnapshot(response, now);
            return response;
        }
        finally
        {
            _arrivalsGate.Release();
        }
    }

    public async Task<LivingSeriesResponse> SeriesAsync(int? tvdbId, int? tmdbId, CancellationToken cancellationToken)
    {
        if (tvdbId is not > 0 && tmdbId is not > 0)
        {
            throw new GatewayException(StatusCodes.Status400BadRequest, "a positive tvdbId or tmdbId is required");
        }

        var untracked = new LivingSeriesResponse(false, tmdbId, tvdbId, null, null, [], null);
        if (!_transport.IsConfigured("sonarr"))
        {
            return untracked;
        }

        var series = tvdbId is > 0
            ? LivingRecords.Series(await SendAsync(
                    "sonarr",
                    string.Create(CultureInfo.InvariantCulture, $"api/v3/series?tvdbId={tvdbId}"),
                    RequestBudget,
                    cancellationToken).ConfigureAwait(false))
                .FirstOrDefault(candidate => candidate.TvdbId == tvdbId)
            : (await AllSeriesAsync(cancellationToken).ConfigureAwait(false))
                .FirstOrDefault(candidate => candidate.TmdbId == tmdbId);
        if (series is null)
        {
            return untracked;
        }

        var episodes = await CachedAsync(
            "sonarr",
            _episodes,
            series.Id,
            string.Create(CultureInfo.InvariantCulture, $"api/v3/episode?seriesId={series.Id}"),
            RequestBudget,
            LivingRecords.Episodes,
            cancellationToken).ConfigureAwait(false);
        var arrivals = (await ArrivalsAsync(cancellationToken).ConfigureAwait(false)).Items
            .Where(arrival => arrival.Kind == "episode" && arrival.TvdbId == series.TvdbId)
            .GroupBy(static arrival => (arrival.SeasonNumber, arrival.EpisodeNumber))
            .ToDictionary(static group => group.Key, static group => group.First());
        var now = _time.GetUtcNow();
        return new LivingSeriesResponse(
            true,
            series.TmdbId ?? tmdbId,
            series.TvdbId ?? tvdbId,
            series.Status,
            series.NextAiring,
            Seasons(series, episodes, arrivals, now),
            now);
    }

    public async Task<LivingSeriesStatusesResponse> SeriesStatusesAsync(CancellationToken cancellationToken)
    {
        if (!_transport.IsConfigured("sonarr"))
        {
            return new LivingSeriesStatusesResponse([]);
        }

        var series = await AllSeriesAsync(cancellationToken).ConfigureAwait(false);
        var airings = await AiringsAsync(cancellationToken).ConfigureAwait(false);
        var now = _time.GetUtcNow();
        var next = airings
            .Where(airing => airing.AirDateUtc > now)
            .GroupBy(static airing => airing.SeriesId)
            .ToDictionary(static group => group.Key, static group => group.Min(static airing => airing.AirDateUtc));
        return new LivingSeriesStatusesResponse(series
            .Where(static candidate => candidate.Status is not null && (candidate.TvdbId is > 0 || candidate.TmdbId is > 0))
            .Select(candidate => new LivingSeriesStatus(
                candidate.TvdbId,
                candidate.TmdbId,
                candidate.Status!,
                next.TryGetValue(candidate.Id, out var airDateUtc) ? airDateUtc : null))
            .ToArray());
    }

    public async Task<LivingMovieResponse> MovieAsync(int? tmdbId, CancellationToken cancellationToken)
    {
        if (tmdbId is not { } id || id <= 0)
        {
            throw new GatewayException(StatusCodes.Status400BadRequest, "a positive tmdbId is required");
        }

        var untracked = new LivingMovieResponse(false, id, false, false, null, null, null, null, null, null);
        if (!_transport.IsConfigured("radarr"))
        {
            return untracked;
        }

        var movie = await CachedAsync(
            "radarr",
            _movies,
            id,
            string.Create(CultureInfo.InvariantCulture, $"api/v3/movie?tmdbId={id}&excludeLocalCovers=true"),
            RequestBudget,
            answer => LivingRecords.Movie(answer, id),
            cancellationToken).ConfigureAwait(false);
        if (movie is null)
        {
            return untracked;
        }

        var arrival = (await ArrivalsAsync(cancellationToken).ConfigureAwait(false)).Items
            .FirstOrDefault(candidate => candidate.Kind == "movie" && candidate.TmdbId == id);
        return new LivingMovieResponse(
            true,
            id,
            movie.Monitored,
            movie.HasFile,
            movie.Status,
            movie.InCinemas,
            movie.DigitalRelease,
            movie.PhysicalRelease,
            arrival,
            _time.GetUtcNow());
    }

    internal static string EpisodeState(
        bool hasFile,
        bool monitored,
        DateTimeOffset? airDateUtc,
        LivingArrival? arrival,
        DateTimeOffset now)
    {
        if (hasFile)
        {
            return "available";
        }

        if (arrival is not null)
        {
            return arrival.Status == LivingQueue.Warning ? LivingQueue.Stalled : arrival.Status;
        }

        if (!monitored)
        {
            return "unmonitored";
        }

        return airDateUtc is not { } aired || aired > now ? "upcoming" : "missing";
    }

    private static IReadOnlyList<LivingSeason> Seasons(
        LivingSeriesRecord series,
        IReadOnlyList<LivingEpisodeRecord> episodes,
        IReadOnlyDictionary<(int?, int?), LivingArrival> arrivals,
        DateTimeOffset now)
        => episodes
            .Where(static episode => episode.SeasonNumber > 0)
            .Select(episode => Episode(episode, arrivals.GetValueOrDefault((episode.SeasonNumber, episode.EpisodeNumber)), now))
            .GroupBy(static episode => episode.SeasonNumber)
            .OrderBy(static group => group.Key)
            .Select(group =>
            {
                var list = group.OrderBy(static episode => episode.EpisodeNumber).ToArray();
                return new LivingSeason(
                    group.Key,
                    series.SeasonMonitored.GetValueOrDefault(group.Key, list.Any(static episode => episode.Monitored)),
                    list.Length,
                    list.Count(static episode => episode.State == "available"),
                    list.Count(static episode => episode.State is LivingQueue.Downloading or LivingQueue.Importing
                        or LivingQueue.Stalled or LivingQueue.Queued),
                    list.Count(static episode => episode.State == "missing"),
                    list.Count(static episode => episode.State == "upcoming"),
                    list.Select(static episode => episode.AirDateUtc).Where(aired => aired > now).Min(),
                    list);
            })
            .ToArray();

    private static LivingEpisode Episode(LivingEpisodeRecord episode, LivingArrival? arrival, DateTimeOffset now)
        => new(
            episode.SeasonNumber,
            episode.EpisodeNumber,
            episode.Title,
            episode.Overview,
            episode.AirDate,
            episode.AirDateUtc,
            episode.Monitored,
            episode.HasFile,
            EpisodeState(episode.HasFile, episode.Monitored, episode.AirDateUtc, arrival, now),
            arrival);

    private LivingArrivalsResponse? FreshArrivals()
        => _arrivals is { } cached && _time.GetUtcNow() - cached.At < ArrivalsLifetime ? cached.Response : null;

    private async Task<(string Service, IReadOnlyList<LivingArrival> Items, SourceStatus Status)> QueueAsync(
        string service,
        CancellationToken cancellationToken)
    {
        if (!_transport.IsConfigured(service))
        {
            return (service, [], new SourceStatus(false, false, false, null, "not configured"));
        }

        if (BackingOff(service))
        {
            return Stale(service, "unavailable");
        }

        try
        {
            var records = new List<JsonObject>();
            var total = 0;
            for (var page = 1; page <= LivingQueue.MaxPages; page++)
            {
                var answer = await SendAsync(service, LivingQueue.Path(service, page), RequestBudget, cancellationToken)
                    .ConfigureAwait(false);
                var pageRecords = LivingQueue.Records(answer);
                records.AddRange(pageRecords);
                total = LivingQueue.TotalRecords(answer) ?? records.Count;
                if (pageRecords.Count < LivingQueue.PageSize || records.Count >= total)
                {
                    break;
                }
            }

            var now = _time.GetUtcNow();
            var items = LivingQueue.Parse(service, records);
            var truncated = total > records.Count;
            _lastGood[service] = new SourceSnapshot(items, now, truncated);
            return (service, items, new SourceStatus(true, true, false, now, null, truncated));
        }
        catch (GatewayException exception) when (exception.Failure != ServiceFailure.RequestFailed)
        {
            Backoff(service, exception.Failure ?? ServiceFailure.Unavailable);
            return Stale(service, CalendarService.FailureReason(exception.Failure ?? ServiceFailure.Unavailable));
        }
        catch (GatewayException exception)
        {
            return Stale(service, CalendarService.FailureReason(exception.Failure ?? ServiceFailure.Unavailable));
        }
    }

    private (string Service, IReadOnlyList<LivingArrival> Items, SourceStatus Status) Stale(string service, string reason)
        => _lastGood.TryGetValue(service, out var last) && _time.GetUtcNow() - last.At < StaleLimit
            ? (service, last.Items, new SourceStatus(true, false, true, last.At, reason, last.Truncated))
            : (service, [], new SourceStatus(true, false, false, null, reason));

    private Task<IReadOnlyList<LivingSeriesRecord>> AllSeriesAsync(CancellationToken cancellationToken)
        => CachedAsync("sonarr", _allSeries, "all", "api/v3/series", SeriesIndexBudget, LivingRecords.Series, cancellationToken);

    private Task<IReadOnlyList<LivingAiringRecord>> AiringsAsync(CancellationToken cancellationToken)
    {
        var today = _time.GetUtcNow().UtcDateTime.Date;
        return CachedAsync(
            "sonarr",
            _airings,
            "all",
            string.Create(
                CultureInfo.InvariantCulture,
                $"api/v3/calendar?start={today:yyyy-MM-dd}&end={today.AddDays(AiringWindowDays):yyyy-MM-dd}&unmonitored=true"),
            SeriesIndexBudget,
            LivingRecords.Airings,
            cancellationToken);
    }

    private async Task<TValue> CachedAsync<TKey, TValue>(
        string service,
        BoundedCache<TKey, TValue> cache,
        TKey key,
        string path,
        TimeSpan budget,
        Func<JsonNode?, TValue> parse,
        CancellationToken cancellationToken)
        where TKey : notnull
    {
        if (cache.TryGet(key, out var cached))
        {
            return cached;
        }

        var value = parse(await SendAsync(service, path, budget, cancellationToken).ConfigureAwait(false));
        cache.Set(key, value);
        return value;
    }

    private async Task<JsonNode?> SendAsync(
        string service,
        string path,
        TimeSpan budget,
        CancellationToken cancellationToken)
    {
        using var bounded = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        bounded.CancelAfter(budget);
        try
        {
            return await _transport.SendAsync(service, path, bounded.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new GatewayException(StatusCodes.Status504GatewayTimeout, $"{service} timed out", ServiceFailure.Timeout);
        }
    }

    private bool BackingOff(string service)
        => _skipUntil.TryGetValue(service, out var until) && _time.GetUtcNow() < until;

    private void Backoff(string service, ServiceFailure failure)
    {
        _skipUntil[service] = _time.GetUtcNow() + OutageBackoff;
        _logger.LogDebug("{Service} queue failed ({Failure}); skipping it for a minute", service, failure);
    }

    private sealed record ArrivalsSnapshot(LivingArrivalsResponse Response, DateTimeOffset At);

    private sealed record SourceSnapshot(IReadOnlyList<LivingArrival> Items, DateTimeOffset At, bool Truncated);
}
