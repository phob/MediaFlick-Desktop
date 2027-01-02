### Fixed

- Releases no longer stays empty or outdated for up to a day after an administrator connects Sonarr or Radarr to the Companion, or changes their address or API key. The next time it loads, it shows what they track. Needs the updated Companion on the server.
- Turning off Sonarr or Radarr in the Companion also removes its releases, instead of keeping them with a warning that the service is unavailable.
