using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.MediaFlick.Api;

[ApiController]
[Authorize]
[Route("MediaFlick/living")]
public sealed class LivingLibraryController : ControllerBase
{
    private readonly LivingLibraryService _living;

    public LivingLibraryController(LivingLibraryService living)
    {
        _living = living;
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

    [HttpGet("movie")]
    [ProducesResponseType<LivingMovieResponse>(StatusCodes.Status200OK)]
    public Task<IActionResult> Movie([FromQuery] int? tmdbId, CancellationToken cancellationToken)
        => RunAsync(() => _living.MovieAsync(tmdbId, cancellationToken));

    private Task<IActionResult> RunAsync<T>(Func<Task<T>> action)
        => CompanionResult.RunAsync(this, action);
}
