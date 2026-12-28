using System.Globalization;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaFlick.Models;

namespace Jellyfin.Plugin.MediaFlick.Services;

public sealed partial class SeerrGateway
{
    private async Task<FutureSeasonChoice?> FutureSeasonsAsync(
        SeerrRequestBody body,
        bool monitor,
        int user,
        CancellationToken cancellationToken)
    {
        var detail = await SendMappedAsync(
            HttpMethod.Get,
            string.Create(CultureInfo.InvariantCulture, $"api/v1/tv/{body.TmdbId}"),
            null,
            user,
            cancellationToken).ConfigureAwait(false) as JsonObject;
        if (JsonRead.Int32(detail?["externalIds"] as JsonObject, "tvdbId") is not (> 0 and var tvdbId))
        {
            return null;
        }

        var newest = Objects(detail?["seasons"])
            .Where(static season => JsonRead.Int32(season, "episodeCount") > 0)
            .Select(static season => JsonRead.Int32(season, "seasonNumber") ?? 0)
            .DefaultIfEmpty()
            .Max();
        return new FutureSeasonChoice(tvdbId, monitor, body.Seasons ?? [], newest);
    }
}
