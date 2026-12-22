using Mint.Server.Voice;
using MintServer = Mint.Server.Server;

[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("Mint.RageCompat.Tests")]

namespace GTANetworkAPI;

// Each named route can be released independently. MiNT resolves overlaps in the mixer.
internal sealed class VoiceRoutes(Func<double, IVoiceChannel> createChannel)
{
    private readonly record struct Key(Player Speaker, double Distance, string Channel);
    private sealed record Route(IVoiceChannel Channel, HashSet<Player> Listeners);
    private readonly Dictionary<Key, Route> routes = [];
    private IVoiceChannel guard;

    internal static VoiceRoutes Default { get; } = new(distance => distance == 0
        ? MintServer.Voice.CreateNonSpatial()
        : MintServer.Voice.CreateSpatial(distance));

    private static Key Validate(Player speaker, Player listener, double maxDistance, string channel)
    {
        if (speaker == null || listener == null || !speaker.Exists || !listener.Exists || speaker == listener)
            throw new ArgumentException("Voice requires two distinct connected players");
        if (!double.IsFinite(maxDistance) || maxDistance < 0)
            throw new ArgumentOutOfRangeException(nameof(maxDistance));
        return new(speaker, maxDistance, channel ?? "");
    }

    internal void Enable(Player speaker, Player listener, double maxDistance, string channel)
    {
        var key = Validate(speaker, listener, maxDistance, channel);
        if (routes.TryGetValue(key, out var route) && route.Listeners.Contains(listener)) return;
        var hadGuard = guard != null;
        // Keep default proximity disabled even after the last explicit route disappears.
        guard ??= createChannel(0);
        var created = route == null;
        try
        {
            if (created)
            {
                route = new(createChannel(maxDistance), []);
                route.Channel.AddPlayer(speaker.NativePlayer);
            }
            route.Channel.AddPlayer(listener.NativePlayer);
            try { route.Channel.MutePlayer(listener.NativePlayer); }
            catch { route.Channel.RemovePlayer(listener.NativePlayer); throw; }
            route.Listeners.Add(listener);
            routes[key] = route;
        }
        catch
        {
            if (created && route?.Channel.Valid == true) route.Channel.Destroy();
            if (!hadGuard && guard.Valid) { guard.Destroy(); guard = null; }
            throw;
        }
    }

    internal void Disable(Player speaker, Player listener, double maxDistance, string channel)
    {
        var key = Validate(speaker, listener, maxDistance, channel);
        guard ??= createChannel(0);
        if (!routes.TryGetValue(key, out var route) || !route.Listeners.Contains(listener)) return;
        route.Channel.RemovePlayer(listener.NativePlayer);
        route.Listeners.Remove(listener);
        if (route.Listeners.Count == 0) Remove(key);
    }

    internal void Disconnect(Player player)
    {
        // A disconnected handle has already been removed from all native channels.
        foreach (var (key, route) in routes)
            if (key.Speaker == player || (route.Listeners.Remove(player) && route.Listeners.Count == 0))
                Remove(key);
    }

    private void Remove(Key key)
    {
        if (routes.Remove(key, out var route) && route.Channel.Valid) route.Channel.Destroy();
    }

    internal void Clear()
    {
        foreach (var key in routes.Keys) Remove(key);
        if (guard?.Valid == true) guard.Destroy();
        guard = null;
    }
}
