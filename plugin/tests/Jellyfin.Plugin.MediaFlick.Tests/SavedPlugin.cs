using System.Xml.Serialization;
using Jellyfin.Plugin.MediaFlick.Configuration;
using Jellyfin.Plugin.MediaFlick.Services;
using MediaBrowser.Model.Serialization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaFlick.Tests;

internal sealed class SavedPlugin : IDisposable
{
    private readonly TemporaryDirectory _directory = new();
    private PluginConfiguration _configuration = new();

    public string FilePath => Path.Combine(_directory.Path, "Jellyfin.Plugin.MediaFlick.xml");

    public string Xml => File.ReadAllText(FilePath);

    public string KeyRing { get; set; } = "keys";

    public bool DiskIsFull { get; set; }

    public CapturingLogger<DataProtectedProviderSecretStore> Log { get; } = new();

    public ServiceConnections Start(string? xml = null)
    {
        if (xml is not null)
        {
            File.WriteAllText(FilePath, xml);
        }

        _configuration = (PluginConfiguration)DiskXml.Instance.DeserializeFromFile(
            typeof(PluginConfiguration),
            FilePath)!;
        var protection = DataProtectionProvider.Create(
            new DirectoryInfo(Path.Combine(_directory.Path, KeyRing)));
        return new ServiceConnections(
            Connections.Secrets(protection, Log),
            () => _configuration,
            mutation =>
            {
                var next = mutation(_configuration);
                if (DiskIsFull)
                {
                    throw new IOException("There is not enough space on the disk");
                }

                ConfigurationFile.Write(DiskXml.Instance, next, FilePath);
                _configuration = next;
            });
    }

    public void Dispose() => _directory.Dispose();
}

internal class DiskXml : IXmlSerializer
{
    public static readonly DiskXml Instance = new();

    public object? DeserializeFromStream(Type type, Stream stream)
        => new XmlSerializer(type).Deserialize(stream);

    public object? DeserializeFromBytes(Type type, byte[] buffer)
        => DeserializeFromStream(type, new MemoryStream(buffer));

    public object? DeserializeFromFile(Type type, string file)
    {
        using var stream = File.OpenRead(file);
        return DeserializeFromStream(type, stream);
    }

    public virtual void SerializeToStream(object obj, Stream stream)
        => new XmlSerializer(obj.GetType()).Serialize(stream, obj);

    public void SerializeToFile(object obj, string file)
    {
        using var stream = File.Create(file);
        SerializeToStream(obj, stream);
    }
}
