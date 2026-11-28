using Jellyfin.Plugin.MediaFlick.Models;
using Jellyfin.Plugin.MediaFlick.Services;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.MediaFlick.Api;

internal static class CompanionResult
{
    public static async Task<IActionResult> RunAsync<T>(ControllerBase controller, Func<Task<T>> action)
    {
        try
        {
            return new JsonResult(await action().ConfigureAwait(false), CompanionJson.CamelCase);
        }
        catch (GatewayException exception)
        {
            return controller.StatusCode(exception.StatusCode, new { error = exception.Message });
        }
    }
}
