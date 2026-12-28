using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal sealed record FutureSeasonChoice(
    int TvdbId,
    bool Monitor,
    IReadOnlyList<int> RequestedSeasons,
    int NewestListedSeason);

internal sealed class FutureSeasonMonitor
{
    private const int Attempts = 60;
    private static readonly TimeSpan DefaultInterval = TimeSpan.FromSeconds(2);
    private readonly IArrTransport _transport;
    private readonly ILogger<FutureSeasonMonitor> _logger;
    private readonly TimeSpan _interval;

    public FutureSeasonMonitor(
        IArrTransport transport,
        ILogger<FutureSeasonMonitor> logger,
        TimeSpan? interval = null)
    {
        _transport = transport;
        _logger = logger;
        _interval = interval ?? DefaultInterval;
    }

    public Task Start(FutureSeasonChoice choice)
        => Task.Run(() => ApplyAsync(choice, CancellationToken.None));

    internal async Task<bool> ApplyAsync(
        FutureSeasonChoice choice,
        CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < Attempts; attempt++)
        {
            await Task.Delay(_interval, cancellationToken).ConfigureAwait(false);
            try
            {
                if (await TryApplyAsync(choice, cancellationToken).ConfigureAwait(false))
                {
                    return true;
                }
            }
            catch (GatewayException exception)
            {
                _logger.LogDebug(
                    "Sonarr did not answer for the future seasons of TVDB {TvdbId} ({Failure}); trying again",
                    choice.TvdbId,
                    exception.Failure);
            }
        }

        _logger.LogWarning(
            "The future seasons choice for TVDB {TvdbId} was not applied: Sonarr has not finished adding the series",
            choice.TvdbId);
        return false;
    }

    private async Task<bool> TryApplyAsync(
        FutureSeasonChoice choice,
        CancellationToken cancellationToken)
    {
        var response = await _transport.SendAsync(
            "sonarr",
            string.Create(CultureInfo.InvariantCulture, $"api/v3/series?tvdbId={choice.TvdbId}"),
            cancellationToken).ConfigureAwait(false);
        var series = (response as JsonArray)?
            .OfType<JsonObject>()
            .FirstOrDefault(series => JsonRead.Int32(series, "tvdbId") == choice.TvdbId);
        if (series is null || !SeerrIsDone(series, choice))
        {
            return false;
        }

        var changed = false;
        var newItems = choice.Monitor ? "all" : "none";
        if (JsonRead.String(series, "monitorNewItems") != newItems)
        {
            series["monitorNewItems"] = newItems;
            changed = true;
        }

        if (choice.Monitor)
        {
            foreach (var season in Seasons(series))
            {
                if (JsonRead.Int32(season, "seasonNumber") > choice.NewestListedSeason
                    && JsonRead.Bool(season, "monitored") != true)
                {
                    season["monitored"] = true;
                    changed = true;
                }
            }
        }

        if (changed)
        {
            await _transport.UpdateSeriesAsync(series, cancellationToken).ConfigureAwait(false);
        }

        return true;
    }

    private static bool SeerrIsDone(JsonObject series, FutureSeasonChoice choice)
        => series["addOptions"] is null
            && Seasons(series)
                .Where(season => choice.RequestedSeasons.Contains(
                    JsonRead.Int32(season, "seasonNumber") ?? 0))
                .All(static season => JsonRead.Bool(season, "monitored") == true);

    private static IEnumerable<JsonObject> Seasons(JsonObject series)
        => (series["seasons"] as JsonArray)?.OfType<JsonObject>() ?? [];
}
