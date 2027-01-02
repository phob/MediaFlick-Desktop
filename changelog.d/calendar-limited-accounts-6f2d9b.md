### Fixed

- Releases and Home's Releases shelf no longer show accounts with limited access the titles Sonarr and Radarr track for the whole server. An account with a parental rating limit, blocked or allowed tags, or only some libraries now sees Jellyfin's own upcoming episodes, and an empty month says why. Past months and movies no longer appear for these accounts. This works with Companion 0.2.3 too.
- The Companion no longer sends its release calendar to accounts with limited access. MediaFlick 0.2.3 and older show them an empty month once the server's Companion is updated. A request with an API key that belongs to no user now gets `401` from the calendar.
