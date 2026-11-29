using System.Security.Claims;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal static class CompanionClaims
{
    public static Guid UserId(ClaimsPrincipal principal)
    {
        var value = principal.Claims.FirstOrDefault(claim =>
            claim.Type.Equals("Jellyfin-UserId", StringComparison.OrdinalIgnoreCase))?.Value;
        return Guid.TryParse(value, out var parsed) ? parsed : Guid.Empty;
    }
}
