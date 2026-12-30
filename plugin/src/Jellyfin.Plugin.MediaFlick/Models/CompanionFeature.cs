// Generated from companion/features.json by `just companion-features`. Do not edit.
using System.Text.Json.Serialization;

namespace Jellyfin.Plugin.MediaFlick.Models;

[JsonConverter(typeof(JsonStringEnumConverter<CompanionFeature>))]
public enum CompanionFeature
{
    [JsonStringEnumMemberName("collection-experience-v1")]
    CollectionExperienceV1,

    [JsonStringEnumMemberName("franchise-memberships-v1")]
    FranchiseMembershipsV1,

    [JsonStringEnumMemberName("calendar")]
    Calendar,

    [JsonStringEnumMemberName("living-library-v1")]
    LivingLibraryV1,

    [JsonStringEnumMemberName("living-series-statuses-v1")]
    LivingSeriesStatusesV1,

    [JsonStringEnumMemberName("seerr")]
    Seerr,

    [JsonStringEnumMemberName("seerr-person-discovery")]
    SeerrPersonDiscovery,

    [JsonStringEnumMemberName("seerr-discovery-v2")]
    SeerrDiscoveryV2,

    [JsonStringEnumMemberName("seerr-discovery-v4")]
    SeerrDiscoveryV4,

    [JsonStringEnumMemberName("seerr-discovery-v5")]
    SeerrDiscoveryV5,

    [JsonStringEnumMemberName("seerr-discovery-v6")]
    SeerrDiscoveryV6,

    [JsonStringEnumMemberName("seerr-request-profiles")]
    SeerrRequestProfiles,

    [JsonStringEnumMemberName("seerr-future-seasons-v1")]
    SeerrFutureSeasonsV1,

    [JsonStringEnumMemberName("ratings-v1")]
    RatingsV1,
}

internal static class CompanionFeatures
{
    internal static IReadOnlyList<CompanionFeatureRule> All { get; } =
    [
        new(CompanionFeature.CollectionExperienceV1, [["mdblist", "tmdb"]], AlwaysAdvertised: true),
        new(CompanionFeature.FranchiseMembershipsV1, [["tmdb"]], AlwaysAdvertised: true),
        new(CompanionFeature.Calendar, [["sonarr", "radarr"]]),
        new(CompanionFeature.LivingLibraryV1, [["sonarr", "radarr"]], PerAccount: true),
        new(CompanionFeature.LivingSeriesStatusesV1, [["sonarr"]], PerAccount: true),
        new(CompanionFeature.Seerr, [["seerr"]]),
        new(CompanionFeature.SeerrPersonDiscovery, [["seerr"]]),
        new(CompanionFeature.SeerrDiscoveryV2, [["seerr"]]),
        new(CompanionFeature.SeerrDiscoveryV4, [["seerr"]]),
        new(CompanionFeature.SeerrDiscoveryV5, [["seerr"]]),
        new(CompanionFeature.SeerrDiscoveryV6, [["seerr"]]),
        new(CompanionFeature.SeerrRequestProfiles, [["seerr"]]),
        new(CompanionFeature.SeerrFutureSeasonsV1, [["seerr"], ["sonarr"]]),
        new(CompanionFeature.RatingsV1, [["mdblist"]]),
    ];
}
