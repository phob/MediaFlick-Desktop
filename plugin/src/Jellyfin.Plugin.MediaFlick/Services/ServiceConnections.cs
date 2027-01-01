using System.Text.Json;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Models;

namespace Jellyfin.Plugin.MediaFlick.Services;

public sealed class ServiceConnections
{
    public const string Sonarr = "sonarr";
    public const string Radarr = "radarr";
    public const string Seerr = "seerr";

    internal const string UnreadableMessage =
        "The saved address and API key cannot be decrypted. Enter both again.";

    private readonly DataProtectedProviderSecretStore _secrets;
    private readonly Func<PluginConfiguration> _read;
    private readonly Action<Func<PluginConfiguration, PluginConfiguration>> _mutate;

    internal ServiceConnections(DataProtectedProviderSecretStore secrets)
        : this(
            secrets,
            static () => Plugin.Instance?.Configuration ?? new PluginConfiguration(),
            MutatePluginConfiguration)
    {
    }

    internal ServiceConnections(
        DataProtectedProviderSecretStore secrets,
        Func<PluginConfiguration> read,
        Action<Func<PluginConfiguration, PluginConfiguration>> mutate)
    {
        _secrets = secrets;
        _read = read;
        _mutate = mutate;
    }

    public bool AutoImportSeerrUsers => _read().AutoImportSeerrUsers;

    public static bool IsKnown(string service) => service is Sonarr or Radarr or Seerr;

    public ServiceConnection Get(string service) => Open(service, Saved(_read(), service));

    public ServiceConnection Preview(string service, ServiceConfigurationUpdate update)
        => Merge(service, Get(service), update);

    public void Save(CompanionConfigurationUpdate update)
        => _mutate(current =>
        {
            var next = current.Copy();
            next.Sonarr = Close(Sonarr, current.Sonarr, update.Sonarr);
            next.Radarr = Close(Radarr, current.Radarr, update.Radarr);
            next.Seerr = Close(Seerr, current.Seerr, update.Seerr);
            next.AutoImportSeerrUsers = update.AutoImportSeerrUsers;
            return next;
        });

    internal bool ProtectPlainText()
    {
        if (!HasPlainText(_read()))
        {
            return false;
        }

        _mutate(WithoutPlainText);
        return true;
    }

    internal PluginConfiguration WithoutPlainText(PluginConfiguration configuration)
    {
        if (!HasPlainText(configuration))
        {
            return configuration;
        }

        var next = configuration.Copy();
        next.Sonarr = WithoutPlainText(Sonarr, configuration.Sonarr);
        next.Radarr = WithoutPlainText(Radarr, configuration.Radarr);
        next.Seerr = WithoutPlainText(Seerr, configuration.Seerr);
        return next;
    }

    private static bool HasPlainText(PluginConfiguration configuration)
        => HasPlainText(configuration.Sonarr)
            || HasPlainText(configuration.Radarr)
            || HasPlainText(configuration.Seerr);

    private static bool HasPlainText(ServiceConfiguration saved)
        => !string.IsNullOrWhiteSpace(saved.BaseUrl) || !string.IsNullOrWhiteSpace(saved.ApiKey);

    private ServiceConfiguration WithoutPlainText(string service, ServiceConfiguration saved)
        => HasPlainText(saved) ? Protect(service, Open(service, saved)) : saved;

    private ServiceConnection Open(string service, ServiceConfiguration saved)
    {
        if (HasPlainText(saved))
        {
            return new() { Enabled = saved.Enabled, BaseUrl = saved.BaseUrl, ApiKey = saved.ApiKey };
        }

        if (string.IsNullOrWhiteSpace(saved.ProtectedConnection))
        {
            return new() { Enabled = saved.Enabled };
        }

        try
        {
            var opened = JsonSerializer.Deserialize<ProtectedFields>(
                _secrets.UnprotectConnection(service, saved.ProtectedConnection));
            if (opened is { BaseUrl: { } baseUrl, ApiKey: { } apiKey })
            {
                return new() { Enabled = saved.Enabled, BaseUrl = baseUrl, ApiKey = apiKey };
            }
        }
        catch (Exception exception) when (exception is InvalidOperationException or JsonException)
        {
        }

        return new() { Enabled = saved.Enabled, Unreadable = true };
    }

    private ServiceConfiguration Protect(string service, ServiceConnection connection)
        => new()
        {
            Enabled = connection.Enabled,
            ProtectedConnection = connection.BaseUrl.Length == 0 && connection.ApiKey.Length == 0
                ? string.Empty
                : _secrets.ProtectConnection(
                    service,
                    JsonSerializer.Serialize(new ProtectedFields(connection.BaseUrl, connection.ApiKey)))
        };

    private ServiceConfiguration Close(
        string service,
        ServiceConfiguration saved,
        ServiceConfigurationUpdate update)
    {
        var connection = Merge(service, Open(service, saved), update);
        return connection.Unreadable
            ? new() { Enabled = connection.Enabled, ProtectedConnection = saved.ProtectedConnection }
            : Protect(service, connection);
    }

    private static ServiceConnection Merge(
        string service,
        ServiceConnection saved,
        ServiceConfigurationUpdate update)
    {
        var baseUrl = update.BaseUrl.Trim().TrimEnd('/');
        var apiKey = update.ApiKey?.Trim() ?? string.Empty;
        if (apiKey.Length > 0)
        {
            return new() { Enabled = update.Enabled, BaseUrl = baseUrl, ApiKey = apiKey };
        }

        if (baseUrl.Length == 0)
        {
            return new() { Enabled = update.Enabled, Unreadable = saved.Unreadable && update.Enabled };
        }

        if (saved.Unreadable)
        {
            throw KeyNeeded(service, UnreadableMessage);
        }

        if (saved.HasApiKey && !IsSameServer(saved.BaseUrl, baseUrl))
        {
            throw KeyNeeded(service, "The saved key is only used with the protocol, host and port it was saved for.");
        }

        return new() { Enabled = update.Enabled, BaseUrl = baseUrl, ApiKey = saved.ApiKey };
    }

    private static GatewayException KeyNeeded(string service, string reason)
        => new(
            StatusCodes.Status400BadRequest,
            $"Enter the {CompanionHttpClient.DisplayName(service)} API key again. {reason}");

    private static bool IsSameServer(string saved, string typed)
        => saved.Trim().TrimEnd('/') == typed || IsSameHost(saved, typed);

    private static bool IsSameHost(string saved, string typed)
        => Uri.TryCreate(saved, UriKind.Absolute, out var savedUri)
            && Uri.TryCreate(typed, UriKind.Absolute, out var typedUri)
            && Uri.Compare(
                savedUri,
                typedUri,
                UriComponents.SchemeAndServer,
                UriFormat.UriEscaped,
                StringComparison.OrdinalIgnoreCase) == 0;

    private static ServiceConfiguration Saved(PluginConfiguration configuration, string service)
        => service switch
        {
            Sonarr => configuration.Sonarr,
            Radarr => configuration.Radarr,
            Seerr => configuration.Seerr,
            _ => throw new ArgumentException("unsupported service", nameof(service))
        };

    private static void MutatePluginConfiguration(Func<PluginConfiguration, PluginConfiguration> mutation)
    {
        var plugin = Plugin.Instance
            ?? throw new InvalidOperationException("plugin configuration is unavailable");
        plugin.MutateConfiguration(mutation);
    }

    private sealed record ProtectedFields(string? BaseUrl, string? ApiKey);
}
