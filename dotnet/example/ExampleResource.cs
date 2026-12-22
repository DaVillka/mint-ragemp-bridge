using GTANetworkAPI;
using IPlayer = Mint.Server.Players.IPlayer;

namespace RageExample;

public sealed class ExampleResource : RageResource
{
    protected override void ConfigureFactories() =>
        RAGE.Entities.Players.CreateEntity = handle => new ExamplePlayer(handle);

    protected override void OnPlayerLoading(IPlayer player)
    {
        // A client configured with waitForLocalPed needs a spawned player before it can send ready.
        if (player.IsSpawned) return;
        player.Model = (uint)PedHash.FreemodeMale01;
        player.Spawn(new Mint.Server.Shared.Vector3(-1338, -3044, 14.2));
    }
}

public sealed class ExamplePlayer(NetHandle handle) : Player(handle)
{
    public int PingCount { get; set; }
}

public sealed class Welcome : Script
{
    [ServerEvent(Event.ResourceStart)]
    private void Start() => Console.WriteLine("[RageExample] welcome started");

    [ServerEvent(Event.PlayerConnected)]
    private void Connected(ExamplePlayer player) =>
        NAPI.Chat.SendChatMessageToPlayer(player, "Use /ping to check the bridge.");

    [ServerEvent(Event.ResourceStop)]
    private void Stop() => Console.WriteLine("[RageExample] welcome stopped");
}

public static class Diagnostics
{
    [ServerEvent(Event.ResourceStart)]
    private static void Start()
    {
        Console.WriteLine("[RageExample] diagnostics started");
        NAPI.Task.Run(() => Console.WriteLine("[RageExample] scheduler tick"));
    }

    [Command("ping", Alias = "bridgeping")]
    [RemoteEvent("example:ping")]
    private static void Ping(ExamplePlayer player) =>
        NAPI.Chat.SendChatMessageToPlayer(player, $"Pong {++player.PingCount}");

    [ServerEvent(Event.ResourceStop)]
    private static void Stop() => Console.WriteLine("[RageExample] diagnostics stopped");
}
