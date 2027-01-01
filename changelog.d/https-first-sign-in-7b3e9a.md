### Changed

- A server address typed without `https://` or `http://` is now tried over HTTPS first. MediaFlick uses HTTP only when nothing speaks HTTPS at that address. When the server does not answer in time, its certificate is not trusted, or another site answers, MediaFlick says so and explains how to use HTTP on purpose. A saved address keeps the scheme it has.
- The sign-in screen warns when it reaches the server over HTTP, because the password is then sent without encryption.

### Fixed

- Signing in to a server address without a scheme no longer sends the password over unencrypted HTTP before a redirect to HTTPS.
- Password and Quick Connect sign-in no longer follow redirects. If the address redirects, sign-in stops and asks for the server's final address.
- When the server check fails, for example while Jellyfin is still starting, the sign-in screen shows the reason instead of `Could not check Quick Connect.`
