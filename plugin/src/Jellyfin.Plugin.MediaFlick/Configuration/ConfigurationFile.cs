using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.MediaFlick.Configuration;

internal static class ConfigurationFile
{
    public static void Write(IXmlSerializer serializer, PluginConfiguration configuration, string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + ".tmp";
        try
        {
            serializer.SerializeToFile(configuration, temporary);
            using (var written = File.OpenHandle(temporary, FileMode.Open, FileAccess.ReadWrite))
            {
                RandomAccess.FlushToDisk(written);
            }

            if (!OperatingSystem.IsWindows() && File.Exists(path))
            {
                File.SetUnixFileMode(temporary, File.GetUnixFileMode(path));
            }

            File.Move(temporary, path, true);
        }
        catch
        {
            File.Delete(temporary);
            throw;
        }
    }
}
