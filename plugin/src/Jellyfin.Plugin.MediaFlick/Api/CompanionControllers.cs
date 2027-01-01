using System.Reflection;
using System.Security.Claims;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using MediaBrowser.Common.Api;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.MediaFlick.Api;

[ApiController]
[Authorize]
[Route("MediaFlick")]
public sealed class InfoController : ControllerBase
{
    private readonly ServiceHealthStore _health;
    private readonly RatingsService _ratings;
    private readonly CollectionProviderService _collections;
    private readonly LivingLibraryAccess _living;
    private readonly ServiceConnections _connections;

    public InfoController(
        ServiceHealthStore health,
        RatingsService ratings,
        CollectionProviderService collections,
        LivingLibraryAccess living,
        ServiceConnections connections)
    {
        _health = health;
        _ratings = ratings;
        _collections = collections;
        _living = living;
        _connections = connections;
    }

    [HttpGet("info")]
    [ProducesResponseType<PluginInfoResponse>(StatusCodes.Status200OK)]
    public async Task<ActionResult<PluginInfoResponse>> GetInfo(
        CancellationToken cancellationToken)
    {
        await _collections.RefreshReadinessAsync(cancellationToken).ConfigureAwait(false);
        var ratings = _ratings.Capability();
        var sonarr = _connections.Get(ServiceConnections.Sonarr).IsConfigured;
        var radarr = _connections.Get(ServiceConnections.Radarr).IsConfigured;
        var seerr = _connections.Get(ServiceConnections.Seerr).IsConfigured;
        var livingAllowed = _living.Allows(User);
        var capabilities = Capabilities(_connections, ratings.Available, livingAllowed);

        var info = new PluginInfoResponse(
            VersionText(typeof(Plugin).Assembly.GetName().Version!),
            1,
            capabilities,
            new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase)
            {
                ["sonarr"] = sonarr && _health.IsHealthy("sonarr"),
                ["radarr"] = radarr && _health.IsHealthy("radarr"),
                ["seerr"] = seerr && _health.IsHealthy("seerr"),
                ["mdblist"] = _collections.MdbListReady,
                ["tmdb"] = _collections.TmdbReady
            },
            ratings,
            (sonarr || radarr) && !livingAllowed);
        return new JsonResult(info, CompanionJson.CamelCase);
    }

    internal static string VersionText(Version version) => version.ToString(version.Revision > 0 ? 4 : 3);

    internal static IReadOnlyList<CompanionFeature> Capabilities(
        ServiceConnections connections,
        bool ratingsAvailable,
        bool livingAllowed)
    {
        var configured = new Dictionary<string, bool>
        {
            ["sonarr"] = connections.Get(ServiceConnections.Sonarr).IsConfigured,
            ["radarr"] = connections.Get(ServiceConnections.Radarr).IsConfigured,
            ["seerr"] = connections.Get(ServiceConnections.Seerr).IsConfigured,
            ["mdblist"] = ratingsAvailable
        };
        return CompanionFeatures.All
            .Where(rule => rule.IsAdvertised(service => configured.GetValueOrDefault(service), livingAllowed))
            .Select(static rule => rule.Feature)
            .ToArray();
    }
}

[ApiController]
[Authorize]
[Route("MediaFlick/calendar")]
[Provides(CompanionFeature.Calendar)]
public sealed class CalendarController : ControllerBase
{
    private readonly CalendarService _calendar;
    private readonly LivingLibraryAccess _access;

    public CalendarController(CalendarService calendar, LivingLibraryAccess access)
    {
        _calendar = calendar;
        _access = access;
    }

    [HttpGet]
    [ProducesResponseType<CalendarResponse>(StatusCodes.Status200OK)]
    public async Task<ActionResult<CalendarResponse>> GetCalendar(
        [FromQuery] DateOnly? start,
        [FromQuery] DateOnly? end,
        CancellationToken cancellationToken)
    {
        var userId = CompanionClaims.UserId(User);
        if (userId == Guid.Empty)
        {
            return Unauthorized(new { error = "the request does not name a Jellyfin user" });
        }

        if (!_access.Allows(userId))
        {
            return new JsonResult(CalendarService.Withheld, CompanionJson.CamelCase);
        }

        try
        {
            var response = await _calendar.GetAsync(start, end, cancellationToken)
                .ConfigureAwait(false);
            return new JsonResult(response, CompanionJson.CamelCase);
        }
        catch (GatewayException exception)
        {
            return StatusCode(exception.StatusCode, new { error = exception.Message });
        }
    }
}

[ApiController]
[Authorize]
[Route("MediaFlick/seerr")]
[Provides(CompanionFeature.Seerr)]
public sealed class SeerrController : ControllerBase
{
    private readonly SeerrGateway _gateway;

    public SeerrController(SeerrGateway gateway)
    {
        _gateway = gateway;
    }

    [HttpGet("status")]
    public Task<IActionResult> Status(CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.StatusAsync(userId, cancellationToken));

    [HttpGet("search")]
    public Task<IActionResult> Search(
        [FromQuery] string query,
        [FromQuery] int page = 1,
        CancellationToken cancellationToken = default)
        => RunAsync(userId => _gateway.SearchAsync(userId, query, page, cancellationToken));

    [HttpGet("person/{tmdbId:int}/credits")]
    [Provides(CompanionFeature.SeerrPersonDiscovery)]
    public Task<IActionResult> PersonCredits(
        int tmdbId,
        CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.PersonCreditsAsync(
            userId,
            tmdbId,
            cancellationToken));

    [HttpGet("discover/{kind}")]
    public Task<IActionResult> Discover(
        string kind,
        [FromQuery] int page = 1,
        [FromQuery] int? genre = null,
        [FromQuery] string? sortBy = null,
        [FromQuery] int? voteAverageGte = null,
        [FromQuery] int? releaseDecade = null,
        [FromQuery] int? studio = null,
        [FromQuery] int? network = null,
        [FromQuery] int? keyword = null,
        [FromQuery] string? mediaType = null,
        [FromQuery] string? timeWindow = null,
        CancellationToken cancellationToken = default)
        => RunAsync(userId => _gateway.DiscoverAsync(
            userId,
            kind,
            page,
            genre,
            sortBy,
            voteAverageGte,
            releaseDecade,
            studio,
            network,
            keyword,
            mediaType,
            timeWindow,
            cancellationToken));

    [HttpGet("companies")]
    [Provides(CompanionFeature.SeerrDiscoveryV5)]
    public Task<IActionResult> Companies(
        [FromQuery] string? query,
        [FromQuery] int page = 1,
        CancellationToken cancellationToken = default)
        => RunAsync(userId => _gateway.CompaniesAsync(userId, query, page, cancellationToken));

    [HttpGet("networks")]
    [Provides(CompanionFeature.SeerrDiscoveryV5)]
    public IActionResult Networks()
        => new JsonResult(new SeerrNetworksResponse(SeerrNetworks.All), CompanionJson.CamelCase);

    [HttpGet("genres/{mediaType}")]
    public Task<IActionResult> Genres(string mediaType, CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.GenresAsync(userId, mediaType, cancellationToken));

    [HttpGet("media/{mediaType}/{tmdbId:int}")]
    public Task<IActionResult> Media(
        string mediaType,
        int tmdbId,
        CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.MediaAsync(
            userId,
            mediaType,
            tmdbId,
            cancellationToken));

    [HttpGet("media/{mediaType}/{tmdbId:int}/related")]
    [Provides(CompanionFeature.SeerrDiscoveryV6)]
    public Task<IActionResult> Related(
        string mediaType,
        int tmdbId,
        CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.RelatedAsync(
            userId,
            mediaType,
            tmdbId,
            cancellationToken));

    [HttpGet("request-options/{mediaType}")]
    [Provides(CompanionFeature.SeerrRequestProfiles)]
    public Task<IActionResult> RequestOptions(
        string mediaType,
        [FromQuery] bool is4k = false,
        CancellationToken cancellationToken = default)
        => RunAsync(userId => _gateway.RequestOptionsAsync(
            userId,
            mediaType,
            is4k,
            cancellationToken));

    [HttpPost("request")]
    public Task<IActionResult> RequestMedia(
        [FromBody] SeerrRequestBody body,
        CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.RequestAsync(userId, body, cancellationToken));

    [HttpGet("requests")]
    public Task<IActionResult> Requests(
        [FromQuery] int take = 40,
        [FromQuery] int skip = 0,
        [FromQuery] string filter = "all",
        CancellationToken cancellationToken = default)
        => RunAsync(userId => _gateway.RequestsAsync(
            userId,
            take,
            skip,
            filter,
            cancellationToken));

    [HttpDelete("request/{requestId:int}")]
    public Task<IActionResult> Cancel(int requestId, CancellationToken cancellationToken)
        => RunAsync(userId => _gateway.CancelAsync(userId, requestId, cancellationToken));

    private async Task<IActionResult> RunAsync<T>(Func<Guid, Task<T>> action)
    {
        var userId = CurrentUserId(User);
        if (userId == Guid.Empty)
        {
            return Unauthorized(new { error = "the Jellyfin user identity is missing" });
        }

        try
        {
            return new JsonResult(
                await action(userId).ConfigureAwait(false),
                CompanionJson.CamelCase);
        }
        catch (GatewayException exception)
        {
            var status = exception.StatusCode == StatusCodes.Status401Unauthorized
                ? StatusCodes.Status403Forbidden
                : exception.StatusCode;
            return StatusCode(status, new { error = exception.Message });
        }
    }

    private static Guid CurrentUserId(ClaimsPrincipal principal) => CompanionClaims.UserId(principal);
}

[ApiController]
[Authorize]
[Route("MediaFlick/collection-experience/v1")]
[Provides(CompanionFeature.CollectionExperienceV1)]
public sealed class CollectionExperienceController : ControllerBase
{
    private readonly CollectionProviderService _collections;

    public CollectionExperienceController(CollectionProviderService collections)
    {
        _collections = collections;
    }

    [HttpPost("preview")]
    public Task<IActionResult> Preview(
        [FromBody] CollectionProviderRequest request,
        CancellationToken cancellationToken)
        => RunAsync(() => _collections.PreviewAsync(request, cancellationToken));

    [HttpPost("results")]
    public Task<IActionResult> Results(
        [FromBody] CollectionProviderRequest request,
        CancellationToken cancellationToken)
        => RunAsync(() => _collections.ResultsAsync(request, cancellationToken));

    [HttpPost("franchises")]
    [Provides(CompanionFeature.FranchiseMembershipsV1)]
    public Task<IActionResult> Franchises(
        [FromBody] FranchiseResolveRequest request,
        CancellationToken cancellationToken)
        => RunAsync(() => _collections.FranchisesAsync(request, cancellationToken));

    [HttpPost("mdblist/search")]
    public Task<IActionResult> SearchPublicLists(
        [FromBody] PublicListSearchRequest request,
        CancellationToken cancellationToken)
        => RunAsync(() => _collections.SearchPublicListsAsync(request, cancellationToken));

    [HttpPost("mdblist/validate")]
    public Task<IActionResult> ValidatePublicList(
        [FromBody] PublicListSelectorRequest request,
        CancellationToken cancellationToken)
        => RunAsync(() => _collections.ValidatePublicListAsync(request, cancellationToken));

    [HttpPost("identities")]
    public Task<IActionResult> ResolveIdentities(
        [FromBody] IdentityResolveRequest request,
        CancellationToken cancellationToken)
        => RunAsync(() => _collections.ResolveIdentitiesAsync(request, cancellationToken));

    [HttpGet("artwork")]
    public async Task<IActionResult> Artwork(
        [FromQuery] string size,
        [FromQuery] string path,
        CancellationToken cancellationToken)
    {
        try
        {
            var response = await _collections.ArtworkAsync(size, path, cancellationToken)
                .ConfigureAwait(false);
            return File(response.Body, response.ContentType);
        }
        catch (GatewayException exception)
        {
            return StatusCode(exception.StatusCode, new { error = exception.Message });
        }
    }

    private Task<IActionResult> RunAsync<T>(Func<Task<T>> action)
        => CompanionResult.RunAsync(this, action);
}

[ApiController]
[Authorize(Policy = Policies.RequiresElevation)]
[Route("MediaFlick/admin")]
public sealed class AdminController : ControllerBase
{
    private readonly CompanionHttpClient _http;
    private readonly ServiceConnections _connections;

    public AdminController(CompanionHttpClient http, ServiceConnections connections)
    {
        _http = http;
        _connections = connections;
    }

    [HttpGet("config")]
    [ProducesResponseType<CompanionConfigurationResponse>(StatusCodes.Status200OK)]
    public ActionResult<CompanionConfigurationResponse> GetConfiguration()
    {
        var response = new CompanionConfigurationResponse(
            Redact(_connections.Get(ServiceConnections.Sonarr)),
            Redact(_connections.Get(ServiceConnections.Radarr)),
            Redact(_connections.Get(ServiceConnections.Seerr)),
            _connections.AutoImportSeerrUsers);
        return new JsonResult(response, CompanionJson.CamelCase);
    }

    [HttpPost("config")]
    public IActionResult UpdateConfiguration([FromBody] CompanionConfigurationUpdate update)
    {
        try
        {
            _connections.Save(update);
            return Ok(new { saved = true });
        }
        catch (GatewayException exception)
        {
            return StatusCode(exception.StatusCode, new { error = exception.Message });
        }
        catch (Exception exception) when (exception
            is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            return StatusCode(
                StatusCodes.Status503ServiceUnavailable,
                new { error = "secure plugin configuration storage is unavailable" });
        }
    }

    [HttpPost("test/{serviceName}")]
    public async Task<IActionResult> TestConnection(
        string serviceName,
        [FromBody] ServiceConfigurationUpdate? candidate,
        CancellationToken cancellationToken)
    {
        var service = serviceName.ToLowerInvariant();
        if (!ServiceConnections.IsKnown(service))
        {
            return NotFound(new { error = "unknown service" });
        }

        try
        {
            var connection = candidate is null
                ? _connections.Get(service)
                : _connections.Preview(service, candidate);
            var version = await _http.TestAsync(service, connection, cancellationToken)
                .ConfigureAwait(false);
            return new JsonResult(
                new ConnectionTestResponse(service, true, version),
                CompanionJson.CamelCase);
        }
        catch (GatewayException exception)
        {
            return StatusCode(exception.StatusCode, new { error = exception.Message });
        }
    }

    private static ServiceConfigurationResponse Redact(ServiceConnection service)
        => new(
            service.Enabled,
            service.BaseUrl,
            service.HasApiKey,
            service.Unreadable ? ServiceConnections.UnreadableMessage : null);
}
