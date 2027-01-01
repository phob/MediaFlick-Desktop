using System.Reflection;
using System.Text.Json;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Services;
using MediaBrowser.Common.Configuration;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace Jellyfin.Plugin.MediaFlick.Tests;

[CollectionDefinition(DisableParallelization = true)]
public sealed class ThePluginInstance;

[Collection<ThePluginInstance>]
public sealed class PluginSaveTests : IDisposable
{
    private readonly TemporaryDirectory _directory = new();
    private readonly RecordingXml _xml = new();
    private readonly Plugin _plugin;

    public PluginSaveTests()
    {
        var paths = DispatchProxy.Create<IApplicationPaths, PathsInOneDirectory>();
        ((PathsInOneDirectory)(object)paths).Directory = _directory.Path;
        _plugin = new Plugin(paths, _xml, NullLogger<Plugin>.Instance);
    }

    [Fact]
    public void AFailedSaveKeepsThePreviousSettingsInUse()
    {
        _plugin.MutateConfiguration(static saved => WithTmdbKey(saved, "saved-ciphertext"));
        _xml.DiskIsFull = true;

        Assert.Throws<IOException>(() =>
            _plugin.MutateConfiguration(static saved => WithTmdbKey(saved, "lost-ciphertext")));

        Assert.Equal("saved-ciphertext", _plugin.Configuration.ProtectedTmdbApiKey);
        Assert.Contains("saved-ciphertext", File.ReadAllText(_plugin.ConfigurationFilePath), StringComparison.Ordinal);
    }

    [Fact]
    public async Task PlainTextSavedThroughJellyfinNeverReachesTheDisk()
    {
        var (connections, migration) = await StartAsync("keys");
        _xml.Written.Clear();

        _plugin.UpdateConfiguration(new PluginConfiguration
        {
            Sonarr = new() { Enabled = true, BaseUrl = "http://sonarr.internal.example:8989", ApiKey = "sonarr-key-1a2b" }
        });

        Assert.NotEmpty(_xml.Written);
        Assert.All(_xml.Written, static written =>
            Assert.DoesNotContain("sonarr-key-1a2b", written, StringComparison.Ordinal));
        Assert.Equal("sonarr-key-1a2b", connections.Get("sonarr").ApiKey);
        await migration.StopAsync(TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task PlainTextSavedThroughJellyfinIsRejectedWhenItCannotBeEncrypted()
    {
        _plugin.MutateConfiguration(static saved => WithTmdbKey(saved, "saved-ciphertext"));
        await File.WriteAllTextAsync(
            Path.Combine(_directory.Path, "not-a-directory"),
            string.Empty,
            TestContext.Current.CancellationToken);
        var (_, migration) = await StartAsync("not-a-directory");
        _xml.Written.Clear();

        Assert.Throws<InvalidOperationException>(() => _plugin.UpdateConfiguration(new PluginConfiguration
        {
            Sonarr = new() { Enabled = true, BaseUrl = "http://sonarr.internal.example:8989", ApiKey = "sonarr-key-1a2b" }
        }));

        Assert.Empty(_xml.Written);
        Assert.Equal("saved-ciphertext", _plugin.Configuration.ProtectedTmdbApiKey);
        Assert.Equal(string.Empty, _plugin.Configuration.Sonarr.ApiKey);
        await migration.StopAsync(TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task MissingValuesSavedThroughJellyfinCountAsEmpty()
    {
        var (connections, migration) = await StartAsync("keys");

        _plugin.UpdateConfiguration(JsonSerializer.Deserialize<PluginConfiguration>(
            """
            {
              "Sonarr": null,
              "Radarr": { "Enabled": true, "ProtectedConnection": null, "BaseUrl": null, "ApiKey": "radarr-key-3c4d" },
              "Seerr": { "Enabled": true, "BaseUrl": "http://seerr.internal.example:5055", "ApiKey": null }
            }
            """)!);

        Assert.False(connections.Get("sonarr").IsConfigured);
        Assert.Equal(string.Empty, connections.Get("radarr").BaseUrl);
        Assert.Equal("radarr-key-3c4d", connections.Get("radarr").ApiKey);
        Assert.Equal("http://seerr.internal.example:5055", connections.Get("seerr").BaseUrl);
        Assert.Equal(string.Empty, connections.Get("seerr").ApiKey);
        Assert.DoesNotContain(
            "radarr-key-3c4d",
            await File.ReadAllTextAsync(_plugin.ConfigurationFilePath, TestContext.Current.CancellationToken),
            StringComparison.Ordinal);
        await migration.StopAsync(TestContext.Current.CancellationToken);
    }

    public void Dispose()
    {
        typeof(Plugin).GetProperty(nameof(Plugin.Instance))!.SetValue(null, null);
        _directory.Dispose();
    }

    private async Task<(ServiceConnections Connections, PlainTextConnectionMigration Migration)> StartAsync(
        string keyRing)
    {
        var connections = new ServiceConnections(Connections.Secrets(
            DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(_directory.Path, keyRing))),
            new CapturingLogger<DataProtectedProviderSecretStore>()));
        var migration = new PlainTextConnectionMigration(
            () => connections,
            NullLogger<PlainTextConnectionMigration>.Instance);
        await migration.StartAsync(TestContext.Current.CancellationToken);
        return (connections, migration);
    }

    private static PluginConfiguration WithTmdbKey(PluginConfiguration saved, string protectedKey)
        => DataProtectedProviderSecretStore.CopyWithSecret(saved, "tmdb", protectedKey);

    private class PathsInOneDirectory : DispatchProxy
    {
        public string Directory { get; set; } = string.Empty;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
            => targetMethod?.ReturnType == typeof(string) ? Directory : null;
    }

    private sealed class RecordingXml : DiskXml
    {
        public List<string> Written { get; } = [];

        public bool DiskIsFull { get; set; }

        public override void SerializeToStream(object obj, Stream stream)
        {
            if (DiskIsFull)
            {
                throw new IOException("There is not enough space on the disk");
            }

            using var copy = new MemoryStream();
            base.SerializeToStream(obj, copy);
            Written.Add(System.Text.Encoding.UTF8.GetString(copy.ToArray()));
            copy.WriteTo(stream);
        }
    }
}
