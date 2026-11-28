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
    internal static readonly TimeSpan OutageBackoff = TimeSpan.FromMinutes(1);
    internal const int DetailCapacity = 500;

    private static readonly string[] Services = ["radarr", "sonarr"];

    private readonly IArrTransport _transport;
    private readonly ILogger<LivingLibraryService> _logger;
    private readonly TimeProvider _time;
    private readonly SemaphoreSlim _arrivalsGate = new(1, 1);
    private readonly ConcurrentDictionary<string, DateTimeOffset> _skipUntil = new(StringComparer.Ordinal);
    private readonly BoundedCache<int, JsonArray> _episodes;
    private readonly BoundedCache<int, JsonObject?> _movies;
    private readonly BoundedCache<string, JsonArray> _allSeries;
    private (LivingArrivalsResponse Response, DateTimeOffset At)? _arrivals;

    internal LivingLibraryService(
        IArrTransport transport,
        ILogger<LivingLibraryService> logger,
        TimeProvider? timeProvider = null)
    {
        _transport = transport;
        _logger = logger;
        _time = timeProvider ?? TimeProvider.System;
        _episodes = new BoundedCache<int, JsonArray>(DetailCapacity, DetailLifetime, _time);
        _movies = new BoundedCache<int, JsonObject?>(DetailCapacity, DetailLifetime, _time);
        _allSeries = new BoundedCache<string, JsonArray>(1, DetailLifetime, _time, StringComparer.Ordinal);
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
            _arrivals = (response, now);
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
            ? (await SendAsync("sonarr", string.Create(CultureInfo.InvariantCulture, $"api/v3/series?tvdbId={tvdbId}"), cancellationToken)
                .ConfigureAwait(false) as JsonArray)?
                .OfType<JsonObject>()
                .FirstOrDefault(candidate => JsonRead.Int32(candidate, "tvdbId") == tvdbId)
            : (await AllSeriesAsync(cancellationToken).ConfigureAwait(false))
                .OfType<JsonObject>()
                .FirstOrDefault(candidate => JsonRead.Int32(candidate, "tmdbId") == tmdbId);
        if (series is null || JsonRead.Int32(series, "id") is not { } seriesId)
        {
            return untracked;
        }

        var episodes = await CachedAsync(
            "sonarr",
            _episodes,
            seriesId,
            string.Create(CultureInfo.InvariantCulture, $"api/v3/episode?seriesId={seriesId}"),
            static answer => answer as JsonArray ?? [],
            cancellationToken).ConfigureAwait(false);
        var seriesTvdbId = JsonRead.Int32(series, "tvdbId");
        var arrivals = (await ArrivalsAsync(cancellationToken).ConfigureAwait(false)).Items
            .Where(arrival => arrival.Kind == "episode" && arrival.TvdbId == seriesTvdbId)
            .GroupBy(static arrival => (arrival.SeasonNumber, arrival.EpisodeNumber))
            .ToDictionary(static group => group.Key, static group => group.First());
        var now = _time.GetUtcNow();
        return new LivingSeriesResponse(
            true,
            JsonRead.Int32(series, "tmdbId") ?? tmdbId,
            seriesTvdbId ?? tvdbId,
            JsonRead.String(series, "status"),
            Utc(series, "nextAiring"),
            Seasons(series, episodes, arrivals, now),
            now);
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
            answer => (answer as JsonArray)?.OfType<JsonObject>()
                .FirstOrDefault(candidate => JsonRead.Int32(candidate, "tmdbId") == id),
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
            JsonRead.Bool(movie, "monitored") ?? false,
            JsonRead.Bool(movie, "hasFile") ?? false,
            JsonRead.String(movie, "status"),
            CalendarService.DateValue(movie, "inCinemas"),
            CalendarService.DateValue(movie, "digitalRelease"),
            CalendarService.DateValue(movie, "physicalRelease"),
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
        JsonObject series,
        JsonArray episodes,
        IReadOnlyDictionary<(int?, int?), LivingArrival> arrivals,
        DateTimeOffset now)
    {
        var monitoredSeasons = ((series["seasons"] as JsonArray)?.OfType<JsonObject>() ?? [])
            .Where(static season => JsonRead.Int32(season, "seasonNumber") is not null)
            .GroupBy(static season => JsonRead.Int32(season, "seasonNumber") ?? 0)
            .ToDictionary(static group => group.Key, static group => JsonRead.Bool(group.First(), "monitored") ?? false);
        return episodes
            .OfType<JsonObject>()
            .Select(episode => Episode(episode, arrivals, now))
            .OfType<LivingEpisode>()
            .Where(static episode => episode.SeasonNumber > 0)
            .GroupBy(static episode => episode.SeasonNumber)
            .OrderBy(static group => group.Key)
            .Select(group =>
            {
                var list = group.OrderBy(static episode => episode.EpisodeNumber).ToArray();
                return new LivingSeason(
                    group.Key,
                    monitoredSeasons.GetValueOrDefault(group.Key, list.Any(static episode => episode.Monitored)),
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
    }

    private static LivingEpisode? Episode(
        JsonObject episode,
        IReadOnlyDictionary<(int?, int?), LivingArrival> arrivals,
        DateTimeOffset now)
    {
        if (JsonRead.Int32(episode, "seasonNumber") is not { } season
            || JsonRead.Int32(episode, "episodeNumber") is not { } number)
        {
            return null;
        }

        var hasFile = JsonRead.Bool(episode, "hasFile") ?? false;
        var monitored = JsonRead.Bool(episode, "monitored") ?? false;
        var aired = Utc(episode, "airDateUtc");
        var arrival = arrivals.GetValueOrDefault((season, number));
        return new LivingEpisode(
            season,
            number,
            JsonRead.String(episode, "title"),
            JsonRead.String(episode, "overview"),
            JsonRead.String(episode, "airDate"),
            aired,
            monitored,
            hasFile,
            EpisodeState(hasFile, monitored, aired, arrival, now),
            arrival);
    }

    private static DateTimeOffset? Utc(JsonObject value, string name)
        => DateTimeOffset.TryParse(
            JsonRead.String(value, name),
            CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal,
            out var parsed)
                ? parsed.ToUniversalTime()
                : null;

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
            return (service, [], new SourceStatus(true, false, false, null, "unavailable"));
        }

        try
        {
            var page = await SendAsync(service, LivingQueue.Path(service), cancellationToken).ConfigureAwait(false);
            return (service, LivingQueue.ParsePage(service, page), new SourceStatus(true, true, false, _time.GetUtcNow(), null));
        }
        catch (GatewayException exception)
        {
            return (service, [], new SourceStatus(
                true,
                false,
                false,
                null,
                CalendarService.FailureReason(exception.Failure ?? ServiceFailure.Unavailable)));
        }
    }

    private async Task<JsonArray> AllSeriesAsync(CancellationToken cancellationToken)
        => await CachedAsync("sonarr", _allSeries, "all", "api/v3/series", static answer => answer as JsonArray ?? [], cancellationToken)
            .ConfigureAwait(false);

    private async Task<TValue> CachedAsync<TKey, TValue>(
        string service,
        BoundedCache<TKey, TValue> cache,
        TKey key,
        string path,
        Func<JsonNode?, TValue> parse,
        CancellationToken cancellationToken)
        where TKey : notnull
    {
        if (cache.TryGet(key, out var cached))
        {
            return cached;
        }

        var value = parse(await SendAsync(service, path, cancellationToken).ConfigureAwait(false));
        cache.Set(key, value);
        return value;
    }

    private async Task<JsonNode?> SendAsync(string service, string path, CancellationToken cancellationToken)
    {
        if (BackingOff(service))
        {
            throw new GatewayException(StatusCodes.Status503ServiceUnavailable, $"{service} is unavailable", ServiceFailure.Unavailable);
        }

        using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        budget.CancelAfter(RequestBudget);
        try
        {
            return await _transport.SendAsync(service, path, budget.Token).ConfigureAwait(false);
        }
        catch (GatewayException exception) when (exception.Failure != ServiceFailure.RequestFailed)
        {
            Backoff(service, exception.Failure ?? ServiceFailure.Unavailable);
            throw;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            Backoff(service, ServiceFailure.Timeout);
            throw new GatewayException(StatusCodes.Status504GatewayTimeout, $"{service} timed out", ServiceFailure.Timeout);
        }
    }

    private bool BackingOff(string service)
        => _skipUntil.TryGetValue(service, out var until) && _time.GetUtcNow() < until;

    private void Backoff(string service, ServiceFailure failure)
    {
        _skipUntil[service] = _time.GetUtcNow() + OutageBackoff;
        _logger.LogDebug("{Service} living library lookup failed ({Failure}); skipping it for a minute", service, failure);
    }
}
