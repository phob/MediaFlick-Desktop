using System.Security.Claims;
using MediaBrowser.Controller.Library;

namespace Jellyfin.Plugin.MediaFlick.Services;

internal sealed record UserAccessFacts(
    bool IsAdministrator,
    bool IsDisabled,
    bool EnableAllFolders,
    int? MaxParentalRatingScore,
    int? MaxParentalRatingSubScore,
    int? PolicyMaxParentalRating,
    int BlockedTags,
    int AllowedTags,
    int BlockUnratedItems);

public sealed class LivingLibraryAccess
{
    private readonly Func<Guid, UserAccessFacts?> _resolve;

    public LivingLibraryAccess(IUserManager users)
        : this(userId => Facts(users, userId))
    {
    }

    internal LivingLibraryAccess(Func<Guid, UserAccessFacts?> resolve)
    {
        _resolve = resolve;
    }

    public bool Allows(Guid userId)
        => userId != Guid.Empty && _resolve(userId) is { } facts && Allows(facts);

    public bool Allows(ClaimsPrincipal principal) => Allows(CompanionClaims.UserId(principal));

    internal static bool Allows(UserAccessFacts facts)
        => !facts.IsDisabled
            && (facts.IsAdministrator
                || (facts.EnableAllFolders
                    && facts.MaxParentalRatingScore is null
                    && facts.MaxParentalRatingSubScore is null
                    && facts.PolicyMaxParentalRating is null
                    && facts.BlockedTags == 0
                    && facts.AllowedTags == 0
                    && facts.BlockUnratedItems == 0));

    private static UserAccessFacts? Facts(IUserManager users, Guid userId)
    {
        var user = users.GetUserById(userId);
        if (user is null || users.GetUserDto(user, null)?.Policy is not { } policy)
        {
            return null;
        }

        return new UserAccessFacts(
            policy.IsAdministrator,
            policy.IsDisabled,
            policy.EnableAllFolders,
            user.MaxParentalRatingScore,
            user.MaxParentalRatingSubScore,
            policy.MaxParentalRating,
            policy.BlockedTags?.Length ?? 0,
            policy.AllowedTags?.Length ?? 0,
            policy.BlockUnratedItems?.Length ?? 0);
    }
}
