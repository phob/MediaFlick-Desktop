using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.MediaFlick.Configuration;

public sealed class ServiceConfiguration
{
    public bool Enabled { get; set; }

    public string ProtectedConnection { get; set; } = string.Empty;

    public string BaseUrl { get; set; } = string.Empty;

    public string ApiKey { get; set; } = string.Empty;
}

public sealed class PluginConfiguration : BasePluginConfiguration
{
    public ServiceConfiguration Sonarr { get; set; } = new();

    public ServiceConfiguration Radarr { get; set; } = new();

    public ServiceConfiguration Seerr { get; set; } = new();

    public bool AutoImportSeerrUsers { get; set; }

    public string ProtectedMdbListApiKey { get; set; } = string.Empty;

    public string ProtectedTmdbApiKey { get; set; } = string.Empty;

    internal PluginConfiguration Copy() => (PluginConfiguration)MemberwiseClone();
}
