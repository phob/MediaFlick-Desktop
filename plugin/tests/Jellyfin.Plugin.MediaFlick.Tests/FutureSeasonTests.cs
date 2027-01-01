using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class FutureSeasonTests
{
    private const int Ballard = 453659;
    private static readonly Guid User = Guid.Parse("7f1c6f0e-8b1a-4b44-9ad6-0b8b6d1f7a01");
    private readonly FakeSonarr _sonarr = new();
    private readonly CapturingLogger<FutureSeasonMonitor> _logger = new();
    private readonly FutureSeasonMonitor _monitor;

    public FutureSeasonTests()
    {
        _monitor = new FutureSeasonMonitor(_sonarr, _logger, TimeSpan.Zero);
    }

    [Fact]
    public async Task ASeasonOnlySonarrListsIsMonitoredWithEveryLaterOne()
    {
        _sonarr.Answer(Series("all", (0, false), (1, true), (2, false), (3, false)));
        _sonarr.Answer(Series("all", (0, false), (1, true), (2, true), (3, false)));

        Assert.True(await Apply(monitor: true, requested: [2], newest: 2));

        var update = Assert.Single(_sonarr.Updates);
        Assert.Equal("all", update["monitorNewItems"]?.GetValue<string>());
        Assert.Equal([1, 2, 3], Monitored(update));
        Assert.Equal("/tv/Ballard", update["path"]?.GetValue<string>());
    }

    [Fact]
    public async Task ASeasonTheUserLeftOutStaysUnmonitored()
    {
        _sonarr.Answer(Series("none", (1, true), (2, false), (3, false)));

        Assert.True(await Apply(monitor: true, requested: [1], newest: 2));

        var update = Assert.Single(_sonarr.Updates);
        Assert.Equal("all", update["monitorNewItems"]?.GetValue<string>());
        Assert.Equal([1, 3], Monitored(update));
    }

    [Fact]
    public async Task WithoutFutureSeasonsSonarrStopsMonitoringNewOnes()
    {
        _sonarr.Answer(Series("all", (1, true), (2, false)));

        Assert.True(await Apply(monitor: false, requested: [1], newest: 1));

        var update = Assert.Single(_sonarr.Updates);
        Assert.Equal("none", update["monitorNewItems"]?.GetValue<string>());
        Assert.Equal([1], Monitored(update));
    }

    [Fact]
    public async Task TheChoiceWaitsUntilSonarrFinishedAddingTheSeries()
    {
        var adding = Series("all", (1, true), (2, false));
        adding["addOptions"] = new JsonObject { ["searchForMissingEpisodes"] = true };
        _sonarr.Answer(null);
        _sonarr.Fail();
        _sonarr.Answer(adding);
        _sonarr.Answer(Series("all", (1, true), (2, false)));

        Assert.True(await Apply(monitor: true, requested: [1], newest: 1));

        Assert.Equal(4, _sonarr.Reads);
        Assert.Equal([1, 2], Monitored(Assert.Single(_sonarr.Updates)));
    }

    [Fact]
    public async Task NothingIsWrittenWhenSonarrAlreadyAgrees()
    {
        _sonarr.Answer(Series("all", (1, true), (2, true)));

        Assert.True(await Apply(monitor: true, requested: [1], newest: 1));

        Assert.Empty(_sonarr.Updates);
    }

    [Fact]
    public async Task ASeriesThatNeverArrivesIsReportedAndLeftAlone()
    {
        _sonarr.Answer(null);

        Assert.False(await Apply(monitor: true, requested: [1], newest: 1));

        Assert.Empty(_sonarr.Updates);
        Assert.Single(_logger.Entries, static entry => entry.Level == LogLevel.Warning);
    }

    [Theory]
    [InlineData(2, false, true, 1)]
    [InlineData(1, false, true, 0)]
    [InlineData(2, true, true, 0)]
    [InlineData(2, false, null, 0)]
    public async Task OnlyAnApprovedRegularRequestWithAChoiceReachesSonarr(
        int status,
        bool is4k,
        bool? futureSeasons,
        int updates)
    {
        _sonarr.Answer(Series("all", (1, true), (2, false)));
        var gateway = new SeerrGateway(
            new FakeSeerr(status),
            NullLogger<SeerrGateway>.Instance,
            futureSeasons: _monitor);

        await gateway.RequestAsync(
            User,
            new SeerrRequestBody("tv", 239826, [1], is4k, null, null, futureSeasons),
            TestContext.Current.CancellationToken);
        await _sonarr.SettledAsync(updates);

        Assert.Equal(updates, _sonarr.Updates.Count);
        Assert.All(_sonarr.Updates, static update => Assert.Equal([1, 2], Monitored(update)));
    }

    [Theory]
    [InlineData(true, true, true)]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    public void TheChoiceIsAdvertisedOnlyWithSeerrAndSonarr(bool seerr, bool sonarr, bool advertised)
    {
        static ServiceConfiguration Service(bool enabled)
            => new() { Enabled = enabled, BaseUrl = "http://arr.local:8989", ApiKey = enabled ? "key" : string.Empty };

        var capabilities = InfoController.Capabilities(
            Connections.Reading(new PluginConfiguration { Seerr = Service(seerr), Sonarr = Service(sonarr) }),
            false,
            false);

        Assert.Equal(advertised, capabilities.Contains(CompanionFeature.SeerrFutureSeasonsV1));
    }

    private Task<bool> Apply(bool monitor, int[] requested, int newest)
        => _monitor.ApplyAsync(
            new FutureSeasonChoice(Ballard, monitor, requested, newest),
            TestContext.Current.CancellationToken);

    private static JsonObject Series(string newItems, params (int Number, bool Monitored)[] seasons)
        => new()
        {
            ["id"] = 65,
            ["tvdbId"] = Ballard,
            ["path"] = "/tv/Ballard",
            ["monitorNewItems"] = newItems,
            ["seasons"] = new JsonArray(seasons
                .Select(static season => (JsonNode)new JsonObject
                {
                    ["seasonNumber"] = season.Number,
                    ["monitored"] = season.Monitored
                })
                .ToArray())
        };

    private static int[] Monitored(JsonObject series)
        => series["seasons"]!.AsArray()
            .Where(static season => season!["monitored"]!.GetValue<bool>())
            .Select(static season => season!["seasonNumber"]!.GetValue<int>())
            .ToArray();

    private sealed class FakeSonarr : IArrTransport
    {
        private readonly List<Func<JsonObject?>> _answers = [];
        private readonly ConcurrentQueue<JsonObject> _updates = new();
        private readonly SemaphoreSlim _updated = new(0);

        public int Reads { get; private set; }

        public IReadOnlyList<JsonObject> Updates => _updates.ToArray();

        public void Answer(JsonObject? series) => _answers.Add(() => series);

        public void Fail() => _answers.Add(static () => throw new GatewayException(
            StatusCodes.Status502BadGateway,
            "upstream failed",
            ServiceFailure.Unreachable));

        public async Task SettledAsync(int updates)
        {
            for (var update = 0; update < updates; update++)
            {
                Assert.True(await _updated.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
            }
        }

        public bool IsConfigured(string service) => service == "sonarr";

        public Task<JsonNode?> SendAsync(string service, string path, CancellationToken cancellationToken)
        {
            Assert.Equal(("sonarr", $"api/v3/series?tvdbId={Ballard}"), (service, path));
            var answer = _answers[Math.Min(Reads++, _answers.Count - 1)]();
            return Task.FromResult<JsonNode?>(answer is null ? new JsonArray() : new JsonArray(answer.DeepClone()));
        }

        public Task UpdateSeriesAsync(JsonObject series, CancellationToken cancellationToken)
        {
            _updates.Enqueue((JsonObject)series.DeepClone());
            _updated.Release();
            return Task.CompletedTask;
        }
    }

    private sealed class FakeSeerr(int status) : ISeerrTransport
    {
        public bool AutoImportUsers => false;

        public Task<JsonNode?> SendAsync(
            HttpMethod method,
            string path,
            JsonNode? body,
            int? seerrUserId,
            CancellationToken cancellationToken)
            => Task.FromResult(JsonNode.Parse(path.Split('?')[0] switch
            {
                "api/v1/user" => $$$"""{"results":[{"id":2,"jellyfinUserId":"{{{User:N}}}"}]}""",
                "api/v1/tv/239826" =>
                    $$$"""{"externalIds":{"tvdbId":{{{Ballard}}}},"seasons":[{"seasonNumber":1,"episodeCount":10},{"seasonNumber":2,"episodeCount":0}]}""",
                "api/v1/request" => $$$"""{"id":5,"status":{{{status}}},"type":"tv","media":{"tmdbId":239826,"status":3}}""",
                _ => "{}"
            }));
    }
}
