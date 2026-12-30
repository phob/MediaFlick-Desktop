### Fixed

- Movie Franchises and My Collections no longer show Missing titles to an account that Jellyfin limits only with **allowed tags**, as was already the case for accounts limited by blocked tags, parental rating or library access.
- An account with access to every library is no longer treated as restricted when Jellyfin still holds an old list of selected libraries for it, so its collections show Missing titles again.
