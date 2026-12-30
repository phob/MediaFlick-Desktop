using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class CompanionFeatureTests
{
    public static TheoryData<string> Recordings()
        => new(typeof(CompanionFeatureTests).Assembly.GetManifestResourceNames().Where(static name => name.StartsWith("Released.", StringComparison.Ordinal)));

    [Theory]
    [MemberData(nameof(Recordings))]
    public void EveryFeatureAReleaseAdvertisedIsStillAdvertised(string recording)
    {
        using var stream = typeof(CompanionFeatureTests).Assembly.GetManifestResourceStream(recording);
        var rows = JsonNode.Parse(stream!)!["advertised"]!.AsArray();
        Assert.Equal(64, rows.Count);
        foreach (var row in rows)
        {
            var services = row!["services"]!.AsArray().Select(static service => (string)service!).ToHashSet();
            ServiceConfiguration Service(string name)
                => services.Contains(name)
                    ? new() { Enabled = true, BaseUrl = "http://service.local", ApiKey = "key" }
                    : new();

            var advertised = InfoController.Capabilities(
                Connections.Reading(new PluginConfiguration
                {
                    Sonarr = Service("sonarr"),
                    Radarr = Service("radarr"),
                    Seerr = Service("seerr")
                }),
                services.Contains("mdblist"),
                !(bool)row["restricted"]!);

            var answered = JsonSerializer.SerializeToNode(advertised, CompanionJson.CamelCase)!.AsArray().Select(static id => (string)id!);
            Assert.Empty(row["capabilities"]!.AsArray().Select(static id => (string)id!).Except(answered));
        }
    }

    [Fact]
    public void EveryRouteDesktopCanCallNamesItsFeature()
    {
        var routes = typeof(InfoController).Assembly.GetTypes()
            .Where(static type => type.IsSubclassOf(typeof(ControllerBase))
                && type.GetCustomAttribute<AuthorizeAttribute>()?.Policy is null
                && type != typeof(InfoController))
            .SelectMany(static type => type.GetMethods().Where(static method => method.GetCustomAttributes<HttpMethodAttribute>().Any()))
            .ToArray();

        Assert.NotEmpty(routes);
        Assert.All(routes, static route => Assert.NotNull(
            route.GetCustomAttribute<ProvidesAttribute>() ?? route.DeclaringType!.GetCustomAttribute<ProvidesAttribute>()));
    }

    [Theory]
    [InlineData("0.3.0.0", "0.3.0")]
    [InlineData("0.3.0.2", "0.3.0.2")]
    public void TheReportedVersionDropsOnlyAnUnusedFourthPart(string assembly, string reported)
        => Assert.Equal(reported, InfoController.VersionText(Version.Parse(assembly)));
}
