using System.Net;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class CalendarRefreshTests : IDisposable
{
    private const string Episode = """[{"title":"Pilot","airDate":"2026-08-26","series":{"title":"Severance"}}]""";
    private const string Film = """[{"title":"Mickey 17","digitalRelease":"2026-08-25T00:00:00Z"}]""";
    private const string OtherFilm = """[{"title":"Flow","digitalRelease":"2026-08-27T00:00:00Z"}]""";

    private readonly ManualTime _time = new(new DateTimeOffset(2026, 8, 24, 12, 0, 0, TimeSpan.Zero));
    private readonly List<string> _requests = [];
    private readonly StubHandler _handler;
    private readonly ServiceConnections _connections;
    private readonly CalendarService _calendar;
    private PluginConfiguration _configuration = new();

    public CalendarRefreshTests()
    {
        _handler = new StubHandler { Respond = Answer };
        _connections = new ServiceConnections(
            Connections.Secrets(new EphemeralDataProtectionProvider()),
            () => _configuration,
            mutation => _configuration = mutation(_configuration));
        var health = new ServiceHealthStore(_time);
        _calendar = new CalendarService(
            new CompanionHttpClient(new StubFactory(_handler), health, NullLogger<CompanionHttpClient>.Instance),
            _connections,
            new CalendarCache(),
            health,
            NullLogger<CalendarService>.Instance,
            _time);
    }

    public void Dispose() => _handler.Dispose();

    [Fact]
    public async Task TheFirstReadAfterSetupShowsReleases()
    {
        await _calendar.RefreshAsync(null, TestContext.Current.CancellationToken);
        Assert.Empty(_requests);

        _configuration = Configured(sonarr: Service("sonarr"), radarr: Service("radarr"));

        Assert.Equal(["Mickey 17", "Pilot"], await TitlesAsync());
        Assert.Equal(["sonarr key", "radarr key"], _requests);
    }

    [Fact]
    public async Task AServiceAddedLaterShowsItsReleasesOnTheNextRead()
    {
        _configuration = Configured(sonarr: Service("sonarr"));
        Assert.Equal(["Pilot"], await TitlesAsync());

        _configuration = Configured(sonarr: Service("sonarr"), radarr: Service("radarr"));

        Assert.Equal(["Mickey 17", "Pilot"], await TitlesAsync());
    }

    [Fact]
    public async Task ANewAddressIsReadOnTheNextRead()
    {
        _configuration = Configured(radarr: Service("radarr"));
        Assert.Equal(["Mickey 17"], await TitlesAsync());

        _configuration.Radarr.BaseUrl = "http://radarr-new:7878";

        Assert.Equal(["Flow"], await TitlesAsync());
        Assert.Equal(["radarr key", "radarr-new key"], _requests);
    }

    [Fact]
    public async Task ACorrectedApiKeyIsUsedOnTheNextRead()
    {
        _configuration = Configured(radarr: Service("radarr", "wrong"));
        var rejected = await ReadAsync();
        Assert.Empty(rejected.Entries);
        Assert.Equal("API key rejected", rejected.Sources["radarr"].Error);

        _configuration = Configured(radarr: Service("radarr"));

        Assert.Equal(["Mickey 17"], await TitlesAsync());
    }

    [Fact]
    public async Task AnUnchangedConfigurationIsReadOncePerDay()
    {
        _configuration = Configured(sonarr: Service("sonarr"), radarr: Service("radarr"));
        await ReadAsync();
        await ReadAsync();
        Assert.Equal(2, _requests.Count);

        _configuration = Configured(sonarr: Service("sonarr"), radarr: Service("radarr"));
        _configuration.Seerr = Service("seerr");
        _configuration.AutoImportSeerrUsers = true;
        _configuration.ProtectedTmdbApiKey = "protected";
        _time.Advance(TimeSpan.FromHours(23));
        await ReadAsync();
        Assert.Equal(2, _requests.Count);

        _time.Advance(TimeSpan.FromHours(1));
        await ReadAsync();
        Assert.Equal(4, _requests.Count);
    }

    [Fact]
    public async Task EditingADisabledServiceAsksNoOneAgain()
    {
        _configuration = Configured(radarr: Service("radarr"));
        await ReadAsync();

        _configuration.Sonarr.BaseUrl = "http://sonarr:8989";
        _configuration.Sonarr.ApiKey = "key";

        Assert.Equal(["Mickey 17"], await TitlesAsync());
        Assert.Single(_requests);
    }

    [Fact]
    public async Task AChangedServiceThatFailsIsNotAskedOnEveryRead()
    {
        _configuration = Configured(radarr: Service("radarr"));
        await ReadAsync();

        _configuration = Configured(radarr: Service("broken"));
        var failed = await ReadAsync();
        await ReadAsync();

        Assert.True(failed.Sources["radarr"].Stale);
        Assert.Equal(["radarr key", "broken key"], _requests);

        _time.Advance(CalendarService.FailureRetryInterval);
        await ReadAsync();
        Assert.Equal(3, _requests.Count);
    }

    [Fact]
    public async Task ADisabledServiceLeavesNoReleasesOrWarningBehind()
    {
        _configuration = Configured(sonarr: Service("sonarr"), radarr: Service("radarr"));
        await ReadAsync();

        _configuration = Configured(sonarr: Service("sonarr"));
        var calendar = await ReadAsync();

        Assert.Equal(["Pilot"], calendar.Entries.Select(static entry => entry.Title));
        Assert.Equal(new SourceStatus(false, false, false, null, "disabled"), calendar.Sources["radarr"]);
    }

    [Fact]
    public async Task OnlyAChangedConnectionIsReadAgainWhenConnectionsAreEncrypted()
    {
        SaveRadarr("radarr", "wrong");
        Assert.Empty(await TitlesAsync());

        SaveRadarr("radarr", "key");
        Assert.Equal(["Mickey 17"], await TitlesAsync());

        var encrypted = _configuration.Radarr.ProtectedConnection;
        SaveRadarr("radarr", null, autoImportSeerrUsers: true);
        Assert.NotEqual(encrypted, _configuration.Radarr.ProtectedConnection);
        Assert.Equal(["Mickey 17"], await TitlesAsync());
        Assert.Equal(["radarr wrong", "radarr key"], _requests);

        SaveRadarr("radarr-new", "key", autoImportSeerrUsers: true);
        Assert.Equal(["Flow"], await TitlesAsync());
        Assert.Equal(["radarr wrong", "radarr key", "radarr-new key"], _requests);
        Assert.Empty(_configuration.Radarr.BaseUrl);
        Assert.Empty(_configuration.Radarr.ApiKey);
    }

    private void SaveRadarr(string host, string? apiKey, bool autoImportSeerrUsers = false)
    {
        var off = new ServiceConfigurationUpdate(false, string.Empty, null);
        _connections.Save(new CompanionConfigurationUpdate(
            off,
            new ServiceConfigurationUpdate(true, $"http://{host}:7878", apiKey),
            off,
            autoImportSeerrUsers));
    }

    private static PluginConfiguration Configured(ServiceConfiguration? sonarr = null, ServiceConfiguration? radarr = null)
        => new() { Sonarr = sonarr ?? new(), Radarr = radarr ?? new() };

    private static ServiceConfiguration Service(string host, string apiKey = "key")
        => new() { Enabled = true, BaseUrl = $"http://{host}:7878", ApiKey = apiKey };

    private Task<CalendarResponse> ReadAsync()
        => _calendar.GetAsync(null, null, TestContext.Current.CancellationToken);

    private async Task<IEnumerable<string>> TitlesAsync()
        => (await ReadAsync()).Entries.Select(static entry => entry.Title);

    private HttpResponseMessage Answer(HttpRequestMessage request)
    {
        var host = request.RequestUri!.Host;
        var apiKey = Assert.Single(request.Headers.GetValues("X-Api-Key"));
        _requests.Add($"{host} {apiKey}");
        return (host, apiKey) switch
        {
            (_, not "key") => StubHandler.Json(HttpStatusCode.Unauthorized, "{}"),
            ("sonarr", _) => StubHandler.Json(HttpStatusCode.OK, Episode),
            ("radarr", _) => StubHandler.Json(HttpStatusCode.OK, Film),
            ("radarr-new", _) => StubHandler.Json(HttpStatusCode.OK, OtherFilm),
            _ => StubHandler.Json(HttpStatusCode.ServiceUnavailable, "{}")
        };
    }
}
