using Jellyfin.Plugin.MediaFlick.Models;

namespace Jellyfin.Plugin.MediaFlick.Services;

public sealed class CalendarCache
{
    private readonly object _gate = new();
    private CalendarState _state = CalendarState.Empty;

    public CalendarState Snapshot()
    {
        lock (_gate)
        {
            return _state;
        }
    }

    public void ReplaceSource(
        string source,
        IReadOnlyList<CalendarEntry> entries,
        DateOnly windowStart,
        DateOnly windowEnd,
        DateTimeOffset refreshedAt)
    {
        lock (_gate)
        {
            var bySource = new Dictionary<string, IReadOnlyList<CalendarEntry>>(
                _state.BySource,
                StringComparer.OrdinalIgnoreCase)
            {
                [source] = entries
            };
            var sources = new Dictionary<string, SourceStatus>(
                _state.Sources,
                StringComparer.OrdinalIgnoreCase)
            {
                [source] = new SourceStatus(true, true, false, refreshedAt, null)
            };
            _state = new CalendarState(
                bySource,
                sources,
                windowStart,
                windowEnd,
                refreshedAt,
                _state.LastAttemptAt);
        }
    }

    public void MarkFailed(string source, string error)
    {
        lock (_gate)
        {
            var sources = new Dictionary<string, SourceStatus>(
                _state.Sources,
                StringComparer.OrdinalIgnoreCase);
            var previous = sources.GetValueOrDefault(source);
            sources[source] = new SourceStatus(
                true,
                false,
                previous?.RefreshedAt is not null,
                previous?.RefreshedAt,
                error);
            _state = _state with { Sources = sources };
        }
    }

    public void Disable(string source)
    {
        lock (_gate)
        {
            var bySource = new Dictionary<string, IReadOnlyList<CalendarEntry>>(
                _state.BySource,
                StringComparer.OrdinalIgnoreCase);
            bySource.Remove(source);
            var sources = new Dictionary<string, SourceStatus>(
                _state.Sources,
                StringComparer.OrdinalIgnoreCase)
            {
                [source] = new SourceStatus(false, false, false, null, "disabled")
            };
            _state = _state with { BySource = bySource, Sources = sources };
        }
    }

    public void MarkRefreshAttempt(DateTimeOffset attemptedAt)
    {
        lock (_gate)
        {
            _state = _state with { LastAttemptAt = attemptedAt };
        }
    }

    public sealed record CalendarState(
        IReadOnlyDictionary<string, IReadOnlyList<CalendarEntry>> BySource,
        IReadOnlyDictionary<string, SourceStatus> Sources,
        DateOnly WindowStart,
        DateOnly WindowEnd,
        DateTimeOffset? RefreshedAt,
        DateTimeOffset? LastAttemptAt)
    {
        public static CalendarState Empty { get; } = new(
            new Dictionary<string, IReadOnlyList<CalendarEntry>>(StringComparer.OrdinalIgnoreCase),
            new Dictionary<string, SourceStatus>(StringComparer.OrdinalIgnoreCase),
            new DateOnly(1900, 1, 1),
            new DateOnly(2100, 1, 1),
            null,
            null);
    }
}
