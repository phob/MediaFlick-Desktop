using System.Globalization;
using Jellyfin.Plugin.MediaFlick.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaFlick;

public sealed class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    private readonly object _configurationLock = new();
    private readonly ILogger<Plugin> _logger;

    public Plugin(
        IApplicationPaths applicationPaths,
        IXmlSerializer xmlSerializer,
        ILogger<Plugin> logger)
        : base(applicationPaths, xmlSerializer)
    {
        _logger = logger;
        Instance = this;
        DeleteLegacyCollectionCache();
    }

    public override string Name => "MediaFlick Companion";

    public override Guid Id => Guid.Parse("11d8f2bb-2b9d-4ce1-8c33-5a0f809dfd2f");

    public static Plugin? Instance { get; private set; }

    internal Func<PluginConfiguration, PluginConfiguration>? Encrypt { get; set; }

    private void DeleteLegacyCollectionCache()
    {
        try
        {
            File.Delete(Path.Combine(DataFolderPath, "collections-v1-cache.json"));
        }
        catch (DirectoryNotFoundException)
        {
        }
        catch (IOException exception)
        {
            _logger.LogWarning(exception, "Could not delete the legacy MediaFlick collection cache");
        }
        catch (UnauthorizedAccessException exception)
        {
            _logger.LogWarning(exception, "Could not delete the legacy MediaFlick collection cache");
        }
    }

    public void MutateConfiguration(Func<PluginConfiguration, PluginConfiguration> mutation)
    {
        ArgumentNullException.ThrowIfNull(mutation);
        lock (_configurationLock)
        {
            UpdateConfiguration(mutation(Configuration));
        }
    }

    public override void UpdateConfiguration(BasePluginConfiguration configuration)
    {
        lock (_configurationLock)
        {
            var previous = Configuration;
            try
            {
                base.UpdateConfiguration(Encrypt?.Invoke((PluginConfiguration)configuration) ?? configuration);
            }
            catch
            {
                Configuration = previous;
                throw;
            }
        }
    }

    public override void SaveConfiguration(PluginConfiguration config)
        => ConfigurationFile.Write(XmlSerializer, config, ConfigurationFilePath);

    public IEnumerable<PluginPageInfo> GetPages()
    {
        yield return new PluginPageInfo
        {
            Name = "MediaFlick Companion",
            EmbeddedResourcePath = string.Format(
                CultureInfo.InvariantCulture,
                "{0}.Configuration.configPage.html",
                GetType().Namespace)
        };
    }
}
