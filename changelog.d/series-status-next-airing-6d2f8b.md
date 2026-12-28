### Added

- Series pages now show whether a series is **Continuing**, **Ended** or **Upcoming**. With the MediaFlick Companion they also show **Cancelled** (from Seerr) and when the next episode airs: the local date and time from Sonarr, or the date from Seerr.
- Series cards on Home and in libraries now carry a **Continuing** or **Ended** badge. With the MediaFlick Companion and Sonarr the badge uses Sonarr's status, as series pages do, instead of Jellyfin's, which can be outdated, and a continuing series shows the date of its next episode instead of **Continuing** when Sonarr knows one within a year. Turn this off under **Settings → Appearance → Cards → Series status**. The choice is saved per account; MediaFlick `0.2.2` and older ignore it.
