namespace Jellyfin.Plugin.MediaFlick.Models;

internal sealed record CompanionFeatureRule(
    CompanionFeature Feature,
    IReadOnlyList<IReadOnlyList<string>> Needs,
    bool AlwaysAdvertised = false,
    bool PerAccount = false)
{
    internal bool IsAdvertised(Func<string, bool> configured, bool accountAllowed)
        => (AlwaysAdvertised || Needs.All(services => services.Any(configured)))
            && (!PerAccount || accountAllowed);
}

[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
internal sealed class ProvidesAttribute(CompanionFeature feature) : Attribute
{
    public CompanionFeature Feature { get; } = feature;
}
