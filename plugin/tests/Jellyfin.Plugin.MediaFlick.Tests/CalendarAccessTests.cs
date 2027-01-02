using System.Text.Json;
using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class CalendarAccessTests
{
    private static readonly Guid UserId = Guid.Parse("7c1f0b6e2d3a4c5b8e9f1a2b3c4d5e6f");

    [Theory]
    [MemberData(nameof(LivingAccessTests.Cases), MemberType = typeof(LivingAccessTests))]
    public async Task OnlyUnrestrictedOrAdministratorAccountsSeeServerWideReleases(string account, bool allowed)
    {
        var calendar = await ReadAsync(LivingAccessTests.Facts(account));

        Assert.Equal(allowed ? ["Mickey 17"] : [], calendar.Entries.Select(static entry => entry.Title));
        Assert.Equal(allowed, calendar.Sources.ContainsKey("radarr"));
    }

    [Fact]
    public void TheWithheldAnswerKeepsTheShapeReleasedDesktopsRead()
        => Assert.Equal(
            """{"entries":[],"refreshedAt":null,"sources":{},"windowStart":"1900-01-01","windowEnd":"2100-01-01","provider":"plugin"}""",
            JsonSerializer.Serialize(CalendarService.Withheld, CompanionJson.CamelCase));

    [Fact]
    public async Task AnUnknownAccountSeesNoReleases()
        => Assert.Empty((await ReadAsync(null)).Entries);

    [Fact]
    public async Task ARequestWithoutAUserIsRefused()
    {
        var answer = await AskAsync(LivingAccessTests.Unrestricted, null);

        Assert.Equal(StatusCodes.Status401Unauthorized, Assert.IsType<UnauthorizedObjectResult>(answer.Result).StatusCode);
    }

    private static async Task<CalendarResponse> ReadAsync(UserAccessFacts? facts)
        => Assert.IsType<CalendarResponse>(Assert.IsType<JsonResult>((await AskAsync(facts, UserId)).Result).Value);

    private static Task<ActionResult<CalendarResponse>> AskAsync(UserAccessFacts? facts, Guid? caller)
    {
        var now = new DateTimeOffset(2026, 8, 24, 12, 0, 0, TimeSpan.Zero);
        var cache = new CalendarCache();
        var film = new CalendarEntry("movie", "2026-08-25", "digital", "Mickey 17", null, null, null, 696506, null, true, false, null);
        cache.ReplaceSource("radarr", [film], CalendarService.CalendarStart, CalendarService.CalendarEnd, now);
        cache.MarkRefreshAttempt(now);
        var health = new ServiceHealthStore();
        using var handler = new StubHandler
        {
            Respond = static _ => throw new InvalidOperationException("a fresh calendar is read from the cache")
        };
        var http = new CompanionHttpClient(new StubFactory(handler), health, NullLogger<CompanionHttpClient>.Instance);
        var service = new CalendarService(http, Connections.Reading(new PluginConfiguration()), cache, health, NullLogger<CalendarService>.Instance, new ManualTime(now));
        var controller = LivingAccessTests.WithCaller(
            new CalendarController(service, new LivingLibraryAccess(id => id == UserId ? facts : null)),
            caller);
        return controller.GetCalendar(new DateOnly(2026, 8, 1), new DateOnly(2026, 8, 31), TestContext.Current.CancellationToken);
    }
}
