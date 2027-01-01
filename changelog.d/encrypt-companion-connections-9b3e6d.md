### Changed

- Companion: when the protocol, host or port of Sonarr, Radarr or Seerr changes, testing or saving the connection asks for the API key again. Changing the address in the settings no longer sends the saved key to the new server.
- Companion: after going back to Companion 0.2.3 or older, Sonarr, Radarr and Seerr are not configured until an administrator enters their addresses and API keys again, because it cannot read the encrypted values. That version stores them in plain text, and saving anything in it removes the encrypted ones.

### Fixed

- Companion: the addresses and API keys of Sonarr, Radarr and Seerr are now encrypted on the Jellyfin server, like the MDBList and TMDB keys. Until now they were stored in plain text. Existing ones are encrypted the next time Jellyfin starts, without entering them again. Backups made before the update still contain the plain keys.
- Companion: when a saved address and key can no longer be decrypted, for example after restoring a server without the plugin's data folder, the settings page shows the service as not configured and asks for both again. Turning the service off and saving without an address and key removes the unreadable ones.
- Companion: when its settings cannot be saved, for example because the disk is full, the previous ones stay in use and the settings page says that saving failed. Until now the new ones were used until the next restart and then lost.
