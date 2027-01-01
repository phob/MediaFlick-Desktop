using System.Collections.Concurrent;
using System.Security.Cryptography;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal static class CredentialProviders
{
    public const string MdbList = "mdblist";
    public const string Tmdb = "tmdb";

    public static string Normalize(string provider)
        => provider.Trim().ToLowerInvariant() switch
        {
            MdbList => MdbList,
            Tmdb => Tmdb,
            _ => throw new ArgumentException("unsupported credential provider", nameof(provider))
        };
}

internal interface IProviderSecretStore
{
    bool IsConfigured(string provider);

    string? Get(string provider);

    void Set(string provider, string secret);

    void Remove(string provider);
}

internal sealed class DataProtectedProviderSecretStore : IProviderSecretStore
{
    private const string ProtectionPurpose =
        "Jellyfin.Plugin.MediaFlick.RatingProviderSecrets.v1";
    private readonly IDataProtector _protector;
    private readonly string _keyRingPath;
    private readonly Func<PluginConfiguration> _readConfiguration;
    private readonly Action<string, string> _writeProtectedValue;
    private readonly ILogger<DataProtectedProviderSecretStore> _logger;
    private readonly ConcurrentDictionary<string, byte> _reportedUnreadable =
        new(StringComparer.Ordinal);

    public DataProtectedProviderSecretStore(
        IDataProtectionProvider provider,
        string keyRingPath,
        ILogger<DataProtectedProviderSecretStore> logger)
        : this(
            provider,
            keyRingPath,
            () => Plugin.Instance?.Configuration ?? new PluginConfiguration(),
            WritePluginConfiguration,
            logger)
    {
    }

    internal DataProtectedProviderSecretStore(
        IDataProtectionProvider provider,
        string keyRingPath,
        Func<PluginConfiguration> readConfiguration,
        Action<string, string> writeProtectedValue,
        ILogger<DataProtectedProviderSecretStore> logger)
    {
        _protector = provider.CreateProtector(ProtectionPurpose);
        _keyRingPath = keyRingPath;
        _readConfiguration = readConfiguration;
        _writeProtectedValue = writeProtectedValue;
        _logger = logger;
        RestrictKeyRingPermissions();
    }

    public bool IsConfigured(string provider)
        => !string.IsNullOrWhiteSpace(ProtectedValue(
            _readConfiguration(),
            CredentialProviders.Normalize(provider)));

    public string? Get(string provider)
    {
        var normalized = CredentialProviders.Normalize(provider);
        var protectedValue = ProtectedValue(_readConfiguration(), normalized);
        if (string.IsNullOrWhiteSpace(protectedValue))
        {
            return null;
        }

        return Unprotect(_protector, normalized, protectedValue);
    }

    public void Set(string provider, string secret)
    {
        var normalized = CredentialProviders.Normalize(provider);
        _writeProtectedValue(normalized, Protect(_protector, normalized, secret));
    }

    public void Remove(string provider)
    {
        var normalized = CredentialProviders.Normalize(provider);
        _writeProtectedValue(normalized, string.Empty);
        _reportedUnreadable.TryRemove(normalized, out _);
    }

    internal string ProtectConnection(string service, string connection)
        => Protect(ConnectionProtector(service), service, connection);

    internal string UnprotectConnection(string service, string protectedConnection)
        => Unprotect(ConnectionProtector(service), service, protectedConnection);

    private IDataProtector ConnectionProtector(string service)
        => _protector.CreateProtector("ServiceConnection", service);

    private string Protect(IDataProtector protector, string name, string value)
    {
        try
        {
            var protectedValue = protector.Protect(value);
            _reportedUnreadable.TryRemove(name, out _);
            RestrictKeyRingPermissions();
            return protectedValue;
        }
        catch (CryptographicException exception)
        {
            _logger.LogWarning(
                exception,
                "The {Provider} credential cannot be encrypted; check that Jellyfin can write to the MediaFlick Companion data directory",
                name);
            throw new InvalidOperationException("the credential cannot be encrypted");
        }
    }

    private string Unprotect(IDataProtector protector, string name, string protectedValue)
    {
        try
        {
            return protector.Unprotect(protectedValue);
        }
        catch (CryptographicException exception)
        {
            if (_reportedUnreadable.TryAdd(name, 0))
            {
                _logger.LogWarning(
                    exception,
                    "The saved {Provider} credential cannot be decrypted; replace or remove it in the MediaFlick Companion settings",
                    name);
            }

            throw new InvalidOperationException("the saved credential cannot be decrypted");
        }
    }

    private static void WritePluginConfiguration(string provider, string protectedValue)
    {
        var plugin = Plugin.Instance
            ?? throw new InvalidOperationException("plugin configuration is unavailable");
        plugin.MutateConfiguration(previous => CopyWithSecret(previous, provider, protectedValue));
    }

    internal static PluginConfiguration CopyWithSecret(
        PluginConfiguration previous,
        string provider,
        string protectedValue)
    {
        var next = previous.Copy();
        if (provider == CredentialProviders.MdbList)
        {
            next.ProtectedMdbListApiKey = protectedValue;
        }
        else
        {
            next.ProtectedTmdbApiKey = protectedValue;
        }

        return next;
    }

    private static string ProtectedValue(PluginConfiguration configuration, string provider)
        => provider == CredentialProviders.MdbList
            ? configuration.ProtectedMdbListApiKey
            : configuration.ProtectedTmdbApiKey;

    private void RestrictKeyRingPermissions()
    {
        if (OperatingSystem.IsWindows() || !Directory.Exists(_keyRingPath))
        {
            return;
        }

        try
        {
            File.SetUnixFileMode(
                _keyRingPath,
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            foreach (var file in Directory.EnumerateFiles(_keyRingPath))
            {
                File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            }
        }
        catch (IOException exception)
        {
            _logger.LogInformation(
                exception,
                "Could not restrict MediaFlick key-ring file modes; protect the plugin data directory with host permissions");
        }
        catch (UnauthorizedAccessException exception)
        {
            _logger.LogInformation(
                exception,
                "Could not restrict MediaFlick key-ring file modes; protect the plugin data directory with host permissions");
        }
    }
}
