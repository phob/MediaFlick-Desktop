using System.Net;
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

    private static async Task<ActionResult<CalendarResponse>> AskAsync(UserAccessFacts? facts, Guid? caller)
    {
        var configuration = new PluginConfiguration
        {
            Radarr = new() { Enabled = true, BaseUrl = "http://radarr:7878", ApiKey = "key" }
        };
        var health = new ServiceHealthStore();
        using var handler = new StubHandler
        {
            Respond = static _ => StubHandler.Json(
                HttpStatusCode.OK,
                """[{"title":"Mickey 17","digitalRelease":"2026-08-25T00:00:00Z"}]""")
        };
        var http = new CompanionHttpClient(new StubFactory(handler), health, NullLogger<CompanionHttpClient>.Instance);
        var service = new CalendarService(http, Connections.Reading(configuration), new CalendarCache(), health, NullLogger<CalendarService>.Instance);
        var controller = LivingAccessTests.WithCaller(
            new CalendarController(service, new LivingLibraryAccess(id => id == UserId ? facts : null)),
            caller);
        return await controller.GetCalendar(new DateOnly(2026, 8, 1), new DateOnly(2026, 8, 31), TestContext.Current.CancellationToken);
    }
}
