using System.Reflection;
using GTANetworkAPI;
using Mint.Server.Players.Actions;
using Mint.Server.Players.Remote;
using IVehicle = Mint.Server.Vehicles.IVehicle;
using IPlayer = Mint.Server.Players.IPlayer;

var native = DispatchProxy.Create<IPlayer, NativeProxy>();
((NativeProxy)(object)native).Values["Id"] = 72u;
((NativeProxy)(object)native).Values["Valid"] = true;
var errors = new List<string>();
using (var host = new RageScriptHost((name, error) => errors.Add(name)))
{
    RAGE.Entities.Players.CreateEntity = handle => new ExtendedPlayer(handle);
    host.Load([Assembly.GetExecutingAssembly()], type => type == typeof(ZFirst) ? -1 : 0);
    var player = EntityFactory.Wrap<Player>(native);
    Check(player is ExtendedPlayer && ReferenceEquals(player, EntityFactory.Wrap(native)), "custom player factory and identity");
    Check(host.EventCount == 2 && host.CommandCount == 4, "event names and command aliases");
    host.Dispatch(Event.ResourceStart);
    host.Tick();
    Check(Events.Log.SequenceEqual(["first", "second", "scheduled", "tick"]), "load order and scheduler");
    host.Dispatch(Event.PlayerDeath, player, null, 42u);
    Check(Events.Log.TakeLast(2).SequenceEqual(["death 42", "also death 42"]), "sender types and weapon hash conversion");
    host.Dispatch(Event.ChatMessage, player, "error");
    Check(errors.Count == 1 && Events.Log.Last() == "chat error", "server handler errors isolated");

    Task Remote(bool allow, object[] args, CancellationToken token = default) =>
        host.DispatchRemote("echo", native, args, p => allow, EntityFactory.Wrap<Player>,
            (name, _) => errors.Add(name), token);
    var before = Events.Log.Count;
    await Remote(false, [27L]);
    await Remote(true, [28L], new CancellationToken(true));
    Check(Events.Log.Count == before && errors.Count == 1, "unauthorized or cancelled remote");
    await Remote(true, [29L]);
    Check(Events.Log.TakeLast(2).SequenceEqual(["echo 29", "async 29"]), "multiple remote subscribers");
    await Remote(true, [1.5d]);
    Check(errors.Count == 3 && Events.Log.Count == before + 2, "fractional integer rejected");
    await Remote(true, [native, 12L]);
    Check(errors.Count == 5 && Events.Log.Count == before + 2, "sender cannot be replaced");
    static bool Authorize(Player player, CommandAttribute cmd) => !cmd.ACLRequired;
    Check(!await host.ExecuteCommand(player, "/missing", Authorize), "unknown command");
    Check(!await host.ExecuteCommand(player, "/private", Authorize), "restricted command denied");
    Check(await host.ExecuteCommand(player, "/ALIAS 5 longer argument", Authorize)
        && Events.Log.Last() == "5:longer argument", "greedy alias");
    Check(await host.ExecuteCommand(player, "test", Authorize)
        && Events.Log.Last() == "4:default", "optional arguments");

    host.Dispatch(Event.ResourceStop);
    host.Dispose();
    host.Dispose();
    Check(Events.Log.TakeLast(4).SequenceEqual(["stop 1", "stop 2", "dispose 2", "dispose 1"]), "clean shutdown");
    await Remote(true, [1]);
    Check(Events.Log.Last() == "dispose 1", "no callbacks after shutdown");
}
using (var next = new RageScriptHost())
{
    Check(EntityFactory.Wrap(native).GetType() == typeof(Player), "factory reset after stop");
    next.Tick();
    Check(next.EventCount == 0 && next.CommandCount == 0 && Events.Log.Last() == "dispose 1", "no stale work");
}
await CheckResource(native);
NapiTests.Run();
Console.WriteLine("RAGE script discovery, lifecycle, events, commands, authorization, factories and NAPI passed.");

static void Check(bool ok, string context)
{
    if (!ok) throw new InvalidOperationException(context);
}

static async Task CheckResource(IPlayer native)
{
    Events.Log.Clear();
    var remote = DispatchProxy.Create<IPlayerRemote, NativeProxy>();
    ((NativeProxy)(object)remote).Responses["Emit"] = args => { Events.Log.Add((string)args[0]!); return null; };
    var actions = DispatchProxy.Create<IPlayerActions, NativeProxy>();
    ((NativeProxy)(object)actions).Responses["SetWeather"] = _ => { Events.Log.Add("weather"); return null; };
    var values = ((NativeProxy)(object)native).Values;
    values["Remote"] = remote;
    values["Actions"] = actions;
    values["SocialId"] = "1234";
    values["Name"] = values["SocialClubName"] = "player";
    values["HwidHash"] = "serial";
    values["Ip"] = "127.0.0.1";
    var vehicle = DispatchProxy.Create<IVehicle, NativeProxy>();
    ((NativeProxy)(object)vehicle).Values["Valid"] = true;
    ((NativeProxy)(object)vehicle).Values["Id"] = 12u;
    values["Vehicle"] = vehicle;
    values["Seat"] = 1;
    var resource = new TestResource();
    resource.Start(() => { }, () => [native]);
    Check(Events.Log.Last() == "loading", "existing players staged before ready");
    Events.Log.Clear();
    resource.Ready(native, [1]);
    resource.StartExit(native, [vehicle, 0, true]);
    await resource.Chat(native, ["/test"], true, default);
    Check(Events.Log.Count == 0, "reject activity before valid ready");
    resource.Ready(native, []);
    resource.Ready(native, []);
    Check(Events.Log.SequenceEqual(["connected 1234", "weather", "mint:ragemp:ready", "mint:ragemp:ready"]),
        "duplicate ready only repeats acknowledgement");
    Events.Log.Clear();
    resource.StartExit(native, [vehicle, 1, true]);
    resource.StartExit(native, [vehicle, 0, "true"]);
    Check(Events.Log.Count == 0, "invalid exit notification");
    resource.StartExit(native, [vehicle, 0L, true]);
    resource.StartExit(native, [vehicle, 0, true]);
    await resource.Chat(native, ["/test"], false, default);
    Check(Events.Log.SequenceEqual(["exit 12", "4:default"]), "deduplicated exit and chat command");
    resource.OnStop();
    resource.OnStop();
    resource.Ready(native, []);
    await resource.Chat(native, ["/test"], true, default);
    Check(Events.Log.Last().StartsWith("dispose "), "resource callbacks disabled on stop");
}

sealed class TestResource : RageResource
{
    protected override void ConfigureFactories() =>
        RAGE.Entities.Players.CreateEntity = handle => new ExtendedPlayer(handle);
    protected override void OnPlayerLoading(IPlayer player) => Events.Log.Add("loading");
}

sealed class ExtendedPlayer(NetHandle handle) : Player(handle);

static class Events
{
    internal static readonly List<string> Log = [];
}

sealed class ZFirst : Script, IDisposable
{
    [ServerEvent(Event.ResourceStart)]
    private void Start()
    {
        Events.Log.Add("first");
        NAPI.Task.Run(() => Events.Log.Add("scheduled"));
    }

    [ServerEvent(Event.PlayerDeath)]
    private static void Death(ExtendedPlayer player, ExtendedPlayer? killer, WeaponHash weapon) =>
        Events.Log.Add($"death {(uint)weapon}");

    [ServerEvent(Event.ChatMessage)]
    private static void Fault() => throw new ArgumentException();

    [RemoteEvent("echo"), RemoteEvent("echo2")]
    private void Echo(ExtendedPlayer player, int number) => Events.Log.Add($"echo {number}");

    [Command("test", GreedyArg = true, Alias = "alias, show")]
    private void Test(ExtendedPlayer player, int number = 4, string text = "default") =>
        Events.Log.Add($"{number}:{text}");

    [ServerEvent(Event.ResourceStop)]
    private void Stop()
    {
        Events.Log.Add("stop 1");
        NAPI.Task.Run(() => Events.Log.Add("stale"));
    }

    public void Dispose() => Events.Log.Add("dispose 1");
}

sealed class Second : Script, IDisposable
{
    [ServerEvent(Event.PlayerConnected)]
    private static void Connected(ExtendedPlayer player) => Events.Log.Add($"connected {player.SocialClubId}");

    [ServerEvent(Event.PlayerExitVehicleAttempt)]
    private static void Exit(Player player, Vehicle vehicle) => Events.Log.Add($"exit {vehicle.Id}");

    [ServerEvent(Event.ResourceStart)]
    private void Start() => Events.Log.Add("second");

    [ServerEvent(Event.Update)]
    private static void Tick() => Events.Log.Add("tick");

    [ServerEvent(Event.PlayerDeath)]
    private static void Death(Player player, Player? killer, uint weapon) => Events.Log.Add($"also death {weapon}");

    [ServerEvent(Event.ChatMessage)]
    private void Chat(Player player, string message) => Events.Log.Add($"chat {message}");

    [RemoteEvent("echo")]
    private async ValueTask Echo(Player player, int number)
    {
        await Task.Yield();
        Events.Log.Add($"async {number}");
    }

    [Command("private", ACLRequired = true)]
    private void Restricted(Player player) => throw new InvalidOperationException();

    [ServerEvent(Event.ResourceStop)]
    private void Stop() => Events.Log.Add("stop 2");

    public void Dispose() => Events.Log.Add("dispose 2");
}
