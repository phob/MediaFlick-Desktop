using System.Security.Claims;
using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class LivingAccessTests
{
    private static readonly Guid UserId = Guid.Parse("4f7c1d2e3a5b4c6d8e9f0a1b2c3d4e5f");

    internal static UserAccessFacts Unrestricted { get; } = new(false, false, true, null, null, null, 0, 0, 0);

    public static TheoryData<string, bool> Cases => new()
    {
        { "unrestricted", true },
        { "administrator", true },
        { "administrator with limits", true },
        { "rating score", false },
        { "rating sub-score", false },
        { "policy rating", false },
        { "folders", false },
        { "blocked tags", false },
        { "allowed tags", false },
        { "unrated items", false },
        { "disabled", false },
        { "disabled administrator", false },
    };

    internal static UserAccessFacts Facts(string name) => name switch
    {
        "unrestricted" => Unrestricted,
        "administrator" => Unrestricted with { IsAdministrator = true },
        "administrator with limits" => new UserAccessFacts(true, false, false, 13, 2, 13, 1, 1, 1),
        "rating score" => Unrestricted with { MaxParentalRatingScore = 13 },
        "rating sub-score" => Unrestricted with { MaxParentalRatingSubScore = 1 },
        "policy rating" => Unrestricted with { PolicyMaxParentalRating = 13 },
        "folders" => Unrestricted with { EnableAllFolders = false },
        "blocked tags" => Unrestricted with { BlockedTags = 1 },
        "allowed tags" => Unrestricted with { AllowedTags = 1 },
        "unrated items" => Unrestricted with { BlockUnratedItems = 1 },
        "disabled" => Unrestricted with { IsDisabled = true },
        "disabled administrator" => Unrestricted with { IsAdministrator = true, IsDisabled = true },
        _ => throw new ArgumentOutOfRangeException(nameof(name))
    };

    internal static ClaimsPrincipal Caller(Guid? userId)
        => new(new ClaimsIdentity(
            userId is { } id ? [new Claim("Jellyfin-UserId", id.ToString("N"))] : [],
            "test"));

    internal static TController WithCaller<TController>(TController controller, Guid? userId)
        where TController : ControllerBase
    {
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext { User = Caller(userId) }
        };
        return controller;
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void OnlyUnrestrictedOrAdministratorAccountsAreAllowed(string name, bool allowed)
    {
        var access = new LivingLibraryAccess(id => id == UserId ? Facts(name) : null);

        Assert.Equal(allowed, access.Allows(Caller(UserId)));
    }

    [Fact]
    public void MissingOrUnknownIdentitiesFailClosed()
    {
        var access = new LivingLibraryAccess(id => id == UserId ? Unrestricted : null);

        Assert.False(access.Allows(Caller(null)));
        Assert.False(access.Allows(Caller(Guid.Empty)));
        Assert.False(access.Allows(Caller(Guid.NewGuid())));
        Assert.False(access.Allows(new ClaimsPrincipal(new ClaimsIdentity([new Claim("Jellyfin-UserId", "not-a-guid")], "test"))));
    }

    [Theory]
    [InlineData("unrestricted", 200)]
    [InlineData("folders", 403)]
    [InlineData("rating score", 403)]
    [InlineData("disabled", 403)]
    public async Task LivingRoutesRefuseRestrictedAccounts(string name, int expected)
    {
        var controller = WithCaller(
            new LivingLibraryController(
                new LivingLibraryService(new NoArr(), NullLogger<LivingLibraryService>.Instance),
                new LivingLibraryAccess(id => id == UserId ? Facts(name) : null)),
            UserId);

        foreach (var result in new[]
        {
            await controller.Arrivals(TestContext.Current.CancellationToken),
            await controller.Series(81189, null, TestContext.Current.CancellationToken),
            await controller.Movie(603, TestContext.Current.CancellationToken)
        })
        {
            Assert.Equal(expected, Status(result));
            if (expected == 403)
            {
                var body = Assert.IsType<ObjectResult>(result).Value;
                Assert.Contains("unrestricted Jellyfin accounts", body?.ToString(), StringComparison.Ordinal);
            }
        }
    }

    [Fact]
    public async Task LivingRoutesNeedAUserIdentity()
    {
        var controller = WithCaller(
            new LivingLibraryController(
                new LivingLibraryService(new NoArr(), NullLogger<LivingLibraryService>.Instance),
                new LivingLibraryAccess(_ => Unrestricted)),
            null);

        Assert.Equal(401, Status(await controller.Arrivals(TestContext.Current.CancellationToken)));
    }

    private static int Status(IActionResult result) => result switch
    {
        JsonResult => 200,
        ObjectResult objectResult => objectResult.StatusCode ?? 200,
        _ => throw new InvalidOperationException(result.GetType().Name)
    };

    private sealed class NoArr : IArrTransport
    {
        public bool IsConfigured(string service) => false;

        public Task<System.Text.Json.Nodes.JsonNode?> SendAsync(string service, string path, CancellationToken cancellationToken)
            => throw new InvalidOperationException("no service is configured");

        public Task UpdateSeriesAsync(System.Text.Json.Nodes.JsonObject series, CancellationToken cancellationToken)
            => throw new InvalidOperationException("no service is configured");
    }
}
