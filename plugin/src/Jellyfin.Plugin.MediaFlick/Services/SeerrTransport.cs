using System.Text.Json.Nodes;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal interface ISeerrTransport
{
    bool AutoImportUsers { get; }

    Task<JsonNode?> SendAsync(
        HttpMethod method,
        string path,
        JsonNode? body,
        int? seerrUserId,
        CancellationToken cancellationToken);
}

internal sealed class CompanionSeerrTransport : ISeerrTransport
{
    private readonly CompanionHttpClient _http;
    private readonly ServiceConnections _connections;

    public CompanionSeerrTransport(CompanionHttpClient http, ServiceConnections connections)
    {
        _http = http;
        _connections = connections;
    }

    public bool AutoImportUsers => _connections.AutoImportSeerrUsers;

    public Task<JsonNode?> SendAsync(
        HttpMethod method,
        string path,
        JsonNode? body,
        int? seerrUserId,
        CancellationToken cancellationToken)
        => _http.SendAsync(
            ServiceConnections.Seerr,
            _connections.Get(ServiceConnections.Seerr),
            method,
            path,
            body,
            seerrUserId,
            cancellationToken);
}
