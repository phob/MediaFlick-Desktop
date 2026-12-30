using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Jellyfin.Plugin.MediaFlick.Tests;

internal static class Connections
{
    public static ServiceConnections Reading(PluginConfiguration configuration)
        => new(
            Secrets(new EphemeralDataProtectionProvider()),
            () => configuration,
            static _ => throw new InvalidOperationException("this test does not save"));

    public static DataProtectedProviderSecretStore Secrets(
        IDataProtectionProvider protection,
        ILogger<DataProtectedProviderSecretStore>? logger = null)
        => new(
            protection,
            string.Empty,
            static () => throw new InvalidOperationException("this test has no provider credentials"),
            static (_, _) => throw new InvalidOperationException("this test has no provider credentials"),
            logger ?? NullLogger<DataProtectedProviderSecretStore>.Instance);
}
