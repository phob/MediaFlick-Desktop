using System.Globalization;
using Jellyfin.Plugin.MediaFlick.Models;

namespace Jellyfin.Plugin.MediaFlick.Services;

public sealed partial class LivingLibraryService
{
    internal const int AiringWindowDays = 365;
    internal const int PremiereLookups = 4;

    public async Task<LivingSeriesStatusesResponse> SeriesStatusesAsync(CancellationToken cancellationToken)
    {
        if (!_transport.IsConfigured("sonarr"))
        {
            return new LivingSeriesStatusesResponse([]);
        }

        var series = (await AllSeriesAsync(cancellationToken).ConfigureAwait(false))
            .Where(static candidate => candidate.Status is not null && (candidate.TvdbId is > 0 || candidate.TmdbId is > 0))
            .ToArray();
        var airings = (await AiringsAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(static airing => airing.SeriesId);
        var now = _time.GetUtcNow();
        using var gate = new SemaphoreSlim(PremiereLookups, PremiereLookups);
        return new LivingSeriesStatusesResponse(await Task.WhenAll(series.Select(async candidate => new LivingSeriesStatus(
            candidate.TvdbId,
            candidate.TmdbId,
            candidate.Status!,
            airings[candidate.Id].Select(static airing => (DateTimeOffset?)airing.AirDateUtc).Where(airDate => airDate > now).Min(),
            await NextSeasonAsync(candidate, airings[candidate.Id], gate, cancellationToken).ConfigureAwait(false))))
            .ConfigureAwait(false));
    }

    private async Task<LivingNextSeason?> NextSeasonAsync(
        LivingSeriesRecord series,
        IEnumerable<LivingAiringRecord> airings,
        SemaphoreSlim gate,
        CancellationToken cancellationToken)
    {
        if (series.Status != "continuing" || series.NewestSeasonWithFiles == 0)
        {
            return null;
        }

        var number = series.SeasonMonitored.Keys
            .Where(season => season > series.NewestSeasonWithFiles)
            .DefaultIfEmpty()
            .Min();
        if (number == 0)
        {
            return null;
        }

        var monitored = series.Monitored && series.SeasonMonitored[number];
        if (airings.FirstOrDefault(airing => airing.SeasonNumber == number && airing.EpisodeNumber == 1) is { } premiere)
        {
            return new LivingNextSeason(number, premiere.AirDateUtc, monitored);
        }

        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var episodes = await EpisodesAsync(series.Id, cancellationToken).ConfigureAwait(false);
            return new LivingNextSeason(
                number,
                episodes.Where(episode => episode.SeasonNumber == number).Min(static episode => episode.AirDateUtc),
                monitored);
        }
        catch (GatewayException)
        {
            return null;
        }
        finally
        {
            gate.Release();
        }
    }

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
}
