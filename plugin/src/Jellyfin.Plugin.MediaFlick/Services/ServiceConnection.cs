namespace Jellyfin.Plugin.MediaFlick.Services;

public sealed class ServiceConnection
{
    public bool Enabled { get; init; }

    public string BaseUrl { get; init; } = string.Empty;

    public string ApiKey { get; init; } = string.Empty;

    public bool Unreadable { get; init; }

    public bool HasApiKey => !string.IsNullOrWhiteSpace(ApiKey);

    public bool IsConfigured
        => Enabled
            && HasApiKey
            && Uri.TryCreate(BaseUrl, UriKind.Absolute, out var uri)
            && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps);
}
