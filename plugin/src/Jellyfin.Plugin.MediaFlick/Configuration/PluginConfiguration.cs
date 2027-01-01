using System.Diagnostics.CodeAnalysis;
using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.MediaFlick.Configuration;

public sealed class ServiceConfiguration
{
    public bool Enabled { get; set; }

    [AllowNull]
    public string ProtectedConnection { get; set => field = value ?? string.Empty; } = string.Empty;

    [AllowNull]
    public string BaseUrl { get; set => field = value ?? string.Empty; } = string.Empty;

    [AllowNull]
    public string ApiKey { get; set => field = value ?? string.Empty; } = string.Empty;
}

public sealed class PluginConfiguration : BasePluginConfiguration
{
    [AllowNull]
    public ServiceConfiguration Sonarr { get; set => field = value ?? new(); } = new();

    [AllowNull]
    public ServiceConfiguration Radarr { get; set => field = value ?? new(); } = new();

    [AllowNull]
    public ServiceConfiguration Seerr { get; set => field = value ?? new(); } = new();

    public bool AutoImportSeerrUsers { get; set; }

    public string ProtectedMdbListApiKey { get; set; } = string.Empty;

    public string ProtectedTmdbApiKey { get; set; } = string.Empty;

    internal PluginConfiguration Copy() => (PluginConfiguration)MemberwiseClone();
}
