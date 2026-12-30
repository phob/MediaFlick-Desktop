using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.MediaFlick.Api;

[ApiController]
[Authorize]
[Route("MediaFlick/living")]
[Provides(CompanionFeature.LivingLibraryV1)]
public sealed class LivingLibraryController : ControllerBase
{
    private readonly LivingLibraryService _living;
    private readonly LivingLibraryAccess _access;

    public LivingLibraryController(LivingLibraryService living, LivingLibraryAccess access)
    {
        _living = living;
        _access = access;
    }

    [HttpGet("arrivals")]
    [ProducesResponseType<LivingArrivalsResponse>(StatusCodes.Status200OK)]
    public Task<IActionResult> Arrivals(CancellationToken cancellationToken)
        => RunAsync(() => _living.ArrivalsAsync(cancellationToken));

    [HttpGet("series")]
    [ProducesResponseType<LivingSeriesResponse>(StatusCodes.Status200OK)]
    public Task<IActionResult> Series(
        [FromQuery] int? tvdbId,
        [FromQuery] int? tmdbId,
        CancellationToken cancellationToken)
        => RunAsync(() => _living.SeriesAsync(tvdbId, tmdbId, cancellationToken));

    [HttpGet("series-statuses")]
    [Provides(CompanionFeature.LivingSeriesStatusesV1)]
    [ProducesResponseType<LivingSeriesStatusesResponse>(StatusCodes.Status200OK)]
    public Task<IActionResult> SeriesStatuses(CancellationToken cancellationToken)
        => RunAsync(() => _living.SeriesStatusesAsync(cancellationToken));

    [HttpGet("movie")]
    [ProducesResponseType<LivingMovieResponse>(StatusCodes.Status200OK)]
    public Task<IActionResult> Movie([FromQuery] int? tmdbId, CancellationToken cancellationToken)
        => RunAsync(() => _living.MovieAsync(tmdbId, cancellationToken));

    private async Task<IActionResult> RunAsync<T>(Func<Task<T>> action)
    {
        var userId = CompanionClaims.UserId(User);
        if (userId == Guid.Empty)
        {
            return Unauthorized(new { error = "the request does not name a Jellyfin user" });
        }

        if (!_access.Allows(userId))
        {
            return StatusCode(
                StatusCodes.Status403Forbidden,
                new { error = "the living library is available only to unrestricted Jellyfin accounts" });
        }

        return await CompanionResult.RunAsync(this, action).ConfigureAwait(false);
    }
}
