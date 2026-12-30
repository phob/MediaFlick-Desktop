### Changed

- A server address typed without `https://` or `http://` is now tried over HTTPS first. MediaFlick uses HTTP only when the server does not answer over HTTPS. A saved address keeps the scheme it has.
- The sign-in screen warns when it reaches the server over HTTP, because the password is then sent without encryption.

### Security

- Signing in to a server address without a scheme no longer sends the password over unencrypted HTTP before a redirect to HTTPS.
- Password and Quick Connect sign-in no longer follow redirects. If the address redirects, sign-in stops and asks for the server's final address.
