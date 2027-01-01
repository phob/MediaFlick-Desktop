using System.Net;
using Jellyfin.Plugin.MediaFlick.Api;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

public sealed class ServiceConnectionTests : IDisposable
{
    private const string SavedBy023 =
        """
        <?xml version="1.0" encoding="utf-8"?>
        <PluginConfiguration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
          <Sonarr>
            <Enabled>true</Enabled>
            <BaseUrl>http://sonarr.internal.example:8989/tv</BaseUrl>
            <ApiKey>sonarr-key-1a2b</ApiKey>
          </Sonarr>
          <Radarr>
            <Enabled>false</Enabled>
            <BaseUrl>http://radarr.internal.example:7878</BaseUrl>
            <ApiKey>radarr-key-3c4d</ApiKey>
          </Radarr>
          <Seerr>
            <Enabled>false</Enabled>
            <BaseUrl />
            <ApiKey />
          </Seerr>
          <AutoImportSeerrUsers>true</AutoImportSeerrUsers>
          <ProtectedMdbListApiKey>mdblist-ciphertext</ProtectedMdbListApiKey>
          <ProtectedTmdbApiKey>tmdb-ciphertext</ProtectedTmdbApiKey>
        </PluginConfiguration>
        """;

    private static readonly ServiceConfigurationUpdate Untouched = new(false, string.Empty, null);

    private readonly SavedPlugin _plugin = new();
    private readonly List<HttpRequestMessage> _sent = [];

    [Fact]
    public async Task PlainTextFromAnOlderCompanionIsEncryptedOnFirstLoad()
    {
        await MigrateAsync(_plugin.Start(SavedBy023));

        AssertNoPlainText();
        Assert.Contains("mdblist-ciphertext", _plugin.Xml, StringComparison.Ordinal);
        Assert.Contains("tmdb-ciphertext", _plugin.Xml, StringComparison.Ordinal);

        var restarted = _plugin.Start();
        AssertConnection(restarted.Get("sonarr"), true, "http://sonarr.internal.example:8989/tv", "sonarr-key-1a2b");
        AssertConnection(restarted.Get("radarr"), false, "http://radarr.internal.example:7878", "radarr-key-3c4d");
        AssertConnection(restarted.Get("seerr"), false, string.Empty, string.Empty);
        Assert.True(restarted.AutoImportSeerrUsers);
    }

    [Fact]
    public async Task PlainTextStaysAndKeepsWorkingWhenTheEncryptedValueCannotBeWritten()
    {
        _plugin.DiskIsFull = true;
        var log = await MigrateAsync(_plugin.Start(SavedBy023));

        Assert.Equal(SavedBy023, _plugin.Xml);
        Assert.Contains(log.Entries, static entry => entry.Level == LogLevel.Warning);
        Assert.All(log.Entries, static entry =>
            Assert.DoesNotContain("sonarr-key-1a2b", entry.Rendered, StringComparison.Ordinal));

        var restarted = _plugin.Start();
        AssertConnection(restarted.Get("sonarr"), true, "http://sonarr.internal.example:8989/tv", "sonarr-key-1a2b");

        _plugin.DiskIsFull = false;
        await MigrateAsync(restarted);
        AssertNoPlainText();
    }

    [Fact]
    public async Task AFailedStartNeverStopsJellyfin()
    {
        var log = new CapturingLogger<PlainTextConnectionMigration>();
        var migration = new PlainTextConnectionMigration(
            static () => throw new InvalidOperationException("plugin data path is unavailable"),
            log);

        await migration.StartAsync(TestContext.Current.CancellationToken);

        Assert.Contains(log.Entries, static entry => entry.Level == LogLevel.Warning);
    }

    [Fact]
    public void AnInterruptedSaveLeavesTheSavedFileIntact()
    {
        _plugin.Start(SavedBy023);

        Assert.Throws<IOException>(() => ConfigurationFile.Write(
            new InterruptedXml(),
            new PluginConfiguration(),
            _plugin.FilePath));

        Assert.Equal(SavedBy023, _plugin.Xml);
        Assert.Equal([_plugin.FilePath], Directory.GetFiles(Path.GetDirectoryName(_plugin.FilePath)!));
    }

    [Fact]
    public void AFullDiskIsReportedWithoutThePathOrTheKey()
    {
        var connections = _plugin.Start(SavedBy023);
        _plugin.DiskIsFull = true;

        var (status, error) = Answer(Admin(connections).UpdateConfiguration(new CompanionConfigurationUpdate(
            new ServiceConfigurationUpdate(true, "http://sonarr.internal.example:8989", "typed-key"),
            Untouched,
            Untouched,
            false)));

        Assert.Equal(StatusCodes.Status503ServiceUnavailable, status);
        Assert.DoesNotContain("typed-key", error, StringComparison.Ordinal);
        Assert.DoesNotContain(_plugin.FilePath, error, StringComparison.Ordinal);
    }

    [Fact]
    public void SavedConnectionsAreEncryptedInTheFile()
    {
        var connections = _plugin.Start(SavedBy023);

        connections.Save(new CompanionConfigurationUpdate(
            new ServiceConfigurationUpdate(true, "http://sonarr.internal.example:8989/tv/", null),
            new ServiceConfigurationUpdate(true, " https://new-radarr.internal.example ", " new-radarr-key "),
            Untouched,
            false));

        AssertNoPlainText();
        Assert.DoesNotContain("new-radarr", _plugin.Xml, StringComparison.Ordinal);
        var restarted = _plugin.Start();
        AssertConnection(restarted.Get("sonarr"), true, "http://sonarr.internal.example:8989/tv", "sonarr-key-1a2b");
        AssertConnection(restarted.Get("radarr"), true, "https://new-radarr.internal.example", "new-radarr-key");
        Assert.False(restarted.AutoImportSeerrUsers);
        Assert.Contains("mdblist-ciphertext", _plugin.Xml, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ALostKeyRingLeavesTheServiceNotConfiguredWithAClearMessage()
    {
        await MigrateAsync(_plugin.Start(SavedBy023));
        _plugin.KeyRing = "another-server";
        var connections = _plugin.Start();

        Assert.False(connections.Get("sonarr").IsConfigured);
        Assert.Empty(InfoController.Capabilities(connections, false, true)
            .Except(InfoController.Capabilities(Connections.Reading(new PluginConfiguration()), false, true)));

        var admin = Admin(connections);
        var shown = Assert.IsType<CompanionConfigurationResponse>(
            Assert.IsType<JsonResult>(admin.GetConfiguration().Result).Value);
        Assert.False(shown.Sonarr.HasApiKey);
        Assert.Equal(string.Empty, shown.Sonarr.BaseUrl);
        Assert.Contains("cannot be decrypted", shown.Sonarr.Error, StringComparison.Ordinal);
        Assert.Null(shown.Seerr.Error);

        var (status, error) = await TestAsync(admin, "http://sonarr.internal.example:8989", null);
        Assert.Equal(StatusCodes.Status400BadRequest, status);
        Assert.Contains("cannot be decrypted", error, StringComparison.Ordinal);
        Assert.Empty(_sent);

        var warning = Assert.Single(_plugin.Log.Entries, static entry =>
            entry.Level == LogLevel.Warning && entry.Message.Contains("sonarr", StringComparison.Ordinal));
        Assert.Contains("cannot be decrypted", warning.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SavingOtherSettingsKeepsAnUnreadableConnectionForWhenTheKeyRingReturns()
    {
        await MigrateAsync(_plugin.Start(SavedBy023));
        _plugin.KeyRing = "another-server";
        _plugin.Start().Save(new CompanionConfigurationUpdate(
            Untouched with { Enabled = true },
            new ServiceConfigurationUpdate(true, "http://radarr.internal.example:7878", "typed-again"),
            Untouched,
            true));
        AssertConnection(
            _plugin.Start().Get("radarr"),
            true,
            "http://radarr.internal.example:7878",
            "typed-again");

        _plugin.KeyRing = "keys";
        AssertConnection(
            _plugin.Start().Get("sonarr"),
            true,
            "http://sonarr.internal.example:8989/tv",
            "sonarr-key-1a2b");
    }

    [Theory]
    [InlineData("192.168.1.5:8989", "192.168.1.5:8989")]
    [InlineData("192.168.1.5:8989/", " 192.168.1.5:8989/ ")]
    public void AnUnchangedAddressWithoutAProtocolDoesNotBlockSavingOtherSettings(string saved, string shown)
    {
        var connections = _plugin.Start(SavedBy023.Replace(
            "http://sonarr.internal.example:8989/tv",
            saved,
            StringComparison.Ordinal));

        connections.Save(new CompanionConfigurationUpdate(
            new ServiceConfigurationUpdate(true, shown, null),
            Untouched,
            Untouched,
            false));

        var restarted = _plugin.Start();
        AssertConnection(restarted.Get("sonarr"), true, "192.168.1.5:8989", "sonarr-key-1a2b");
        Assert.False(restarted.AutoImportSeerrUsers);
    }

    [Theory]
    [InlineData("192.168.1.6:8989")]
    [InlineData("http://192.168.1.5:8989")]
    public void AChangedAddressWithoutAProtocolNeedsTheKeyAgain(string typed)
    {
        var connections = _plugin.Start(SavedBy023.Replace(
            "http://sonarr.internal.example:8989/tv",
            "192.168.1.5:8989",
            StringComparison.Ordinal));

        Assert.Throws<GatewayException>(() =>
            connections.Preview("sonarr", new ServiceConfigurationUpdate(true, typed, null)));
    }

    [Fact]
    public async Task TurningAnUnreadableServiceOffWithoutAnAddressOrKeyForgetsTheConnection()
    {
        await MigrateAsync(_plugin.Start(SavedBy023));
        _plugin.KeyRing = "another-server";
        var connections = _plugin.Start();
        Assert.True(connections.Get("sonarr").Unreadable);

        connections.Save(new CompanionConfigurationUpdate(Untouched, Untouched, Untouched, false));

        AssertConnection(_plugin.Start().Get("sonarr"), false, string.Empty, string.Empty);
        _plugin.KeyRing = "keys";
        AssertConnection(_plugin.Start().Get("sonarr"), false, string.Empty, string.Empty);
    }

    [Fact]
    public async Task AnEncryptedConnectionOnlyOpensForItsOwnService()
    {
        await MigrateAsync(_plugin.Start(SavedBy023));
        var swapped = _plugin.Xml
            .Replace("Sonarr>", "Other>", StringComparison.Ordinal)
            .Replace("Radarr>", "Sonarr>", StringComparison.Ordinal)
            .Replace("Other>", "Radarr>", StringComparison.Ordinal);

        var connections = _plugin.Start(swapped);

        Assert.True(connections.Get("sonarr").Unreadable);
        Assert.True(connections.Get("radarr").Unreadable);
    }

    [Theory]
    [InlineData("http://attacker.example:8989/tv")]
    [InlineData("http://sonarr.internal.example:9999/tv")]
    [InlineData("https://sonarr.internal.example:8989/tv")]
    [InlineData("http://sonarr.internal.example:8989@attacker.example/tv")]
    public async Task ASavedKeyIsNeverSentToAnotherHost(string typed)
    {
        var connections = _plugin.Start(SavedBy023);
        var admin = Admin(connections);

        var (status, error) = await TestAsync(admin, typed, null);
        Assert.Equal(StatusCodes.Status400BadRequest, status);
        Assert.Contains("Enter the Sonarr API key again", error, StringComparison.Ordinal);

        (status, error) = Answer(admin.UpdateConfiguration(new CompanionConfigurationUpdate(
            new ServiceConfigurationUpdate(true, typed, " "),
            Untouched,
            Untouched,
            false)));
        Assert.Equal(StatusCodes.Status400BadRequest, status);
        Assert.Contains("Enter the Sonarr API key again", error, StringComparison.Ordinal);

        Assert.Empty(_sent);
        Assert.Equal(SavedBy023, _plugin.Xml);
        AssertConnection(connections.Get("sonarr"), true, "http://sonarr.internal.example:8989/tv", "sonarr-key-1a2b");
    }

    [Theory]
    [InlineData("http://sonarr.internal.example:8989", null, "sonarr-key-1a2b")]
    [InlineData("http://SONARR.internal.example:8989/other/", "", "sonarr-key-1a2b")]
    [InlineData("http://attacker.example:8989", "typed-key", "typed-key")]
    public async Task TheConnectionTestUsesTheSavedKeyOnTheSameHostAndATypedKeyAnywhere(
        string typed,
        string? key,
        string sent)
    {
        var (status, _) = await TestAsync(Admin(_plugin.Start(SavedBy023)), typed, key);

        Assert.Equal(StatusCodes.Status200OK, status);
        var request = Assert.Single(_sent);
        Assert.Equal(new Uri(typed).Host, request.RequestUri!.Host);
        Assert.Equal(sent, request.Headers.GetValues("X-Api-Key").Single());
    }

    [Fact]
    public async Task NothingIsSavedOrSentToTheClientWhenEncryptionIsUnavailable()
    {
        _plugin.KeyRing = Path.GetFileName(_plugin.FilePath);
        var connections = _plugin.Start(SavedBy023);

        var (status, error) = Answer(Admin(connections).UpdateConfiguration(new CompanionConfigurationUpdate(
            new ServiceConfigurationUpdate(true, "http://sonarr.internal.example:8989", "typed-key"),
            Untouched,
            Untouched,
            false)));

        Assert.Equal(StatusCodes.Status503ServiceUnavailable, status);
        Assert.DoesNotContain("typed-key", error, StringComparison.Ordinal);
        Assert.Contains(_plugin.Log.Entries, static entry =>
            entry.Level == LogLevel.Warning && entry.Message.Contains("cannot be encrypted", StringComparison.Ordinal));
        Assert.Equal(SavedBy023, _plugin.Xml);

        await MigrateAsync(connections);
        Assert.Equal(SavedBy023, _plugin.Xml);
        Assert.True(connections.Get("sonarr").IsConfigured);
    }

    [Fact]
    public void ClearingTheAddressForgetsTheSavedKey()
    {
        _plugin.Start(SavedBy023).Save(new CompanionConfigurationUpdate(Untouched, Untouched, Untouched, false));

        var restarted = _plugin.Start();
        AssertConnection(restarted.Get("sonarr"), false, string.Empty, string.Empty);
        AssertConnection(restarted.Get("radarr"), false, string.Empty, string.Empty);
    }

    public void Dispose() => _plugin.Dispose();

    private static async Task<CapturingLogger<PlainTextConnectionMigration>> MigrateAsync(ServiceConnections connections)
    {
        var log = new CapturingLogger<PlainTextConnectionMigration>();
        await new PlainTextConnectionMigration(() => connections, log)
            .StartAsync(TestContext.Current.CancellationToken);
        return log;
    }

    private AdminController Admin(ServiceConnections connections)
        => new(
            new CompanionHttpClient(
                new StubFactory(new StubHandler
                {
                    Respond = request =>
                    {
                        _sent.Add(request);
                        return StubHandler.Json(HttpStatusCode.OK, """{"version":"4.0.0"}""");
                    }
                }),
                new ServiceHealthStore(),
                NullLogger<CompanionHttpClient>.Instance),
            connections);

    private static async Task<(int Status, string Error)> TestAsync(
        AdminController admin,
        string baseUrl,
        string? apiKey)
        => Answer(await admin.TestConnection(
            "Sonarr",
            new ServiceConfigurationUpdate(true, baseUrl, apiKey),
            TestContext.Current.CancellationToken));

    private static (int Status, string Error) Answer(IActionResult result)
        => result is ObjectResult { StatusCode: { } status, Value: { } value }
            ? (status, value.ToString()!)
            : (StatusCodes.Status200OK, string.Empty);

    private void AssertNoPlainText()
    {
        foreach (var secret in new[] { "sonarr.internal", "sonarr-key", "radarr.internal", "radarr-key" })
        {
            Assert.DoesNotContain(secret, _plugin.Xml, StringComparison.OrdinalIgnoreCase);
        }
    }

    private static void AssertConnection(
        ServiceConnection connection,
        bool enabled,
        string baseUrl,
        string apiKey)
    {
        Assert.Equal((enabled, baseUrl, apiKey), (connection.Enabled, connection.BaseUrl, connection.ApiKey));
        Assert.False(connection.Unreadable);
    }

    private sealed class InterruptedXml : DiskXml
    {
        public override void SerializeToStream(object obj, Stream stream)
        {
            stream.Write("<?xml version="u8);
            throw new IOException("There is not enough space on the disk");
        }
    }
}
