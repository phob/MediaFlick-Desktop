using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Mvc;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed partial class RatingsTests
{
    private static readonly Guid LivingCaller = Guid.Parse("9a8b7c6d5e4f40312a1b0c9d8e7f6a5b");

    [Theory]
    [InlineData("unrestricted", true, true, false)]
    [InlineData("administrator", true, true, false)]
    [InlineData("folders", true, false, true)]
    [InlineData("rating score", true, false, true)]
    [InlineData("unrestricted", false, false, false)]
    [InlineData("folders", false, false, false)]
    [InlineData("missing", true, false, true)]
    public async Task InfoAdvertisesTheLivingLibraryOnlyToUnrestrictedAccounts(
        string account,
        bool sonarr,
        bool advertised,
        bool restricted)
    {
        using var fixture = new RatingsFixture();
        var configuration = new PluginConfiguration
        {
            Sonarr = sonarr
                ? new ServiceConfiguration { Enabled = true, BaseUrl = "http://sonarr.local:8989", ApiKey = "key" }
                : new ServiceConfiguration()
        };
        var controller = LivingAccessTests.WithCaller(
            new InfoController(
                new ServiceHealthStore(),
                fixture.Service,
                fixture.Collections,
                new LivingLibraryAccess(id => id == LivingCaller && account != "missing" ? LivingAccessTests.Facts(account) : null),
                Connections.Reading(configuration)),
            account == "missing" ? null : LivingCaller);

        var result = await controller.GetInfo(TestContext.Current.CancellationToken);
        var info = Assert.IsType<PluginInfoResponse>(Assert.IsType<JsonResult>(result.Result).Value);

        Assert.Equal(advertised, info.Capabilities.Contains(CompanionFeature.LivingLibraryV1));
        Assert.Equal(advertised, info.Capabilities.Contains(CompanionFeature.LivingSeriesStatusesV1));
        Assert.Equal(restricted, info.LivingLibraryRestricted);
        Assert.Equal(sonarr, info.Capabilities.Contains(CompanionFeature.Calendar));
    }
}
