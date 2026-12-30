using System.Reflection;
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
        var connections = new ServiceConnections(Connections.Secrets(
            DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(_directory.Path, "keys"))),
            new CapturingLogger<DataProtectedProviderSecretStore>()));
        var migration = new PlainTextConnectionMigration(
            () => connections,
            NullLogger<PlainTextConnectionMigration>.Instance);
        await migration.StartAsync(TestContext.Current.CancellationToken);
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

    public void Dispose()
    {
        typeof(Plugin).GetProperty(nameof(Plugin.Instance))!.SetValue(null, null);
        _directory.Dispose();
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
