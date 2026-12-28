namespace Jellyfin.Plugin.MediaFlick.Models;

public sealed record LivingArrival(
    string Id,
    string Kind,
    string Title,
    string? SeriesTitle,
    int? SeasonNumber,
    int? EpisodeNumber,
    int? TmdbId,
    int? TvdbId,
    string Status,
    double Progress,
    long? EtaSeconds,
    string? Quality,
    string? StatusHint,
    string? PosterPath,
    string? LibraryItemId = null,
    string? SeriesLibraryItemId = null);

public sealed record LivingArrivalsResponse(
    IReadOnlyList<LivingArrival> Items,
    DateTimeOffset? RefreshedAt,
    IReadOnlyDictionary<string, SourceStatus> Sources);

public sealed record LivingEpisode(
    int SeasonNumber,
    int EpisodeNumber,
    string? Title,
    string? Overview,
    string? AirDate,
    DateTimeOffset? AirDateUtc,
    bool Monitored,
    bool HasFile,
    string State,
    LivingArrival? Arrival);

public sealed record LivingSeason(
    int SeasonNumber,
    bool Monitored,
    int EpisodeCount,
    int AvailableCount,
    int DownloadingCount,
    int MissingCount,
    int UpcomingCount,
    DateTimeOffset? NextAirDateUtc,
    IReadOnlyList<LivingEpisode> Episodes);

public sealed record LivingSeriesResponse(
    bool Tracked,
    int? TmdbId,
    int? TvdbId,
    string? SeriesStatus,
    DateTimeOffset? NextAiringUtc,
    IReadOnlyList<LivingSeason> Seasons,
    DateTimeOffset? RefreshedAt);

public sealed record LivingNextSeason(int SeasonNumber, DateTimeOffset? AirDateUtc, bool Monitored);

public sealed record LivingSeriesStatus(
    int? TvdbId,
    int? TmdbId,
    string Status,
    DateTimeOffset? NextAiringUtc,
    LivingNextSeason? NextSeason);

public sealed record LivingSeriesStatusesResponse(IReadOnlyList<LivingSeriesStatus> Items);

public sealed record LivingMovieResponse(
    bool Tracked,
    int? TmdbId,
    bool Monitored,
    bool HasFile,
    string? ReleaseStatus,
    string? InCinemas,
    string? DigitalRelease,
    string? PhysicalRelease,
    LivingArrival? Arrival,
    DateTimeOffset? RefreshedAt);
