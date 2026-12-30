using MediaBrowser.Model.Plugins;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal sealed class PlainTextConnectionMigration : IHostedService
{
    private readonly Func<ServiceConnections> _connections;
    private readonly ILogger<PlainTextConnectionMigration> _logger;

    public PlainTextConnectionMigration(
        Func<ServiceConnections> connections,
        ILogger<PlainTextConnectionMigration> logger)
    {
        _connections = connections;
        _logger = logger;
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        Migrate();
        if (Plugin.Instance is { } plugin)
        {
            plugin.ConfigurationChanged += OnConfigurationChanged;
        }

        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        if (Plugin.Instance is { } plugin)
        {
            plugin.ConfigurationChanged -= OnConfigurationChanged;
        }

        return Task.CompletedTask;
    }

    private void OnConfigurationChanged(object? sender, BasePluginConfiguration configuration) => Migrate();

    private void Migrate()
    {
        try
        {
            if (_connections().ProtectPlainText())
            {
                _logger.LogInformation(
                    "Encrypted the saved Sonarr, Radarr and Seerr addresses and API keys");
            }
        }
        catch (Exception exception)
        {
            _logger.LogWarning(
                exception,
                "Could not encrypt the saved Sonarr, Radarr and Seerr addresses and API keys; they stay in plain text and are tried again at the next start");
        }
    }
}
