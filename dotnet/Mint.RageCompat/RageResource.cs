using System.Reflection;
using Mint.Server.Players;
using Mint.Server.Values;
using Mint.Server.Vehicles;
using M = Mint.Server.Server;
using static GTANetworkAPI.RageScriptHost;

namespace GTANetworkAPI;

/// <summary>Derive one resource per server mod. The MiNT resource owns all SDK subscriptions.</summary>
public abstract class RageResource : Mint.Server.Resources.Resource
{
    private readonly HashSet<IPlayer> _ready = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<IPlayer, (IVehicle Vehicle, long Seat, bool Active, long When)> _exits =
        new(ReferenceEqualityComparer.Instance);
    private RageScriptHost _host;
    private bool _running;

    protected virtual IEnumerable<Assembly> ScriptAssemblies => [GetType().Assembly];
    protected virtual int StartupOrder(Type script) => 0;
    protected virtual void ConfigureFactories() { }
    protected virtual void OnPlayerLoading(IPlayer player) { }
    protected virtual bool AuthorizeCommand(Player player, CommandAttribute command) => !command.ACLRequired;
    protected virtual void OnHandlerError(string name, Exception error)
    {
        // Do not echo arbitrary network argument values or sensitive command lines into logs.
        if (error is ArgumentException)
            Console.Error.WriteLine($"[RAGE] Rejected arguments for {name}.");
        else
            Console.Error.WriteLine($"[RAGE] {name}: {error.GetBaseException()}");
    }

    protected override void ConfigureScriptValues(ScriptValueConfiguration values) =>
        RageScriptHost.ConfigureScriptValues(values);

    public sealed override void OnStart() => Start(BindEvents, () => M.World.Players.All);

    internal void Start(Action bindEvents, Func<IEnumerable<IPlayer>> players)
    {
        if (_host != null) throw new InvalidOperationException("RAGE host already started.");
        _host = new RageScriptHost(OnHandlerError);
        try
        {
            ConfigureFactories();
            _host.Load(ScriptAssemblies, StartupOrder);
            bindEvents();
            _host.Dispatch(Event.ResourceStart);
            _running = true;
            foreach (var player in players())
                if (player.Valid) OnPlayerLoading(player);
        }
        catch
        {
            OnStop();
            throw;
        }
    }

    public sealed override void OnTick()
    {
        if (_running) _host.Tick();
    }

    public sealed override void OnStop()
    {
        var host = _host;
        if (host == null) return;
        _host = null;
        bool started = _running;
        _running = false;
        try
        {
            if (started) host.Dispatch(Event.ResourceStop);
        }
        finally
        {
            _exits.Clear();
            _ready.Clear();
            host.Dispose();
        }
    }

    private static Player WrapPlayer(IPlayer player) => EntityFactory.Wrap<Player>(player);
    private static Vehicle WrapVehicle(IVehicle vehicle) => EntityFactory.Wrap<Vehicle>(vehicle);
    private bool Authorized(IPlayer player) => _running && player.Valid && _ready.Contains(player);

    private void BindEvents()
    {
        var events = M.Events;
        _host.BindClientEvents(Authorized, WrapPlayer, OnHandlerError);
        events.OnClient(Prefix + "ready", Ready);
        events.OnClient(Prefix + "vehicle:startExit", StartExit);
        events.OnClientAsync(Prefix + "chat", (p, args, token) => Chat(p, args, false, token));
        events.OnClientAsync(Prefix + "command", (p, args, token) => Chat(p, args, true, token));
        events.OnPlayerConnect += player => { if (_running) OnPlayerLoading(player); };
        events.OnPlayerDisconnect += Disconnected;
        events.OnPlayerSpawn += player =>
        {
            if (Authorized(player)) _host.Dispatch(Event.PlayerSpawn, WrapPlayer(player));
        };
        events.OnPlayerDeath += (player, killer, weapon) =>
        {
            if (!Authorized(player)) return;
            var source = killer as IPlayer;
            var hash = unchecked((uint)weapon);
            player.Remote.Emit(Prefix + "lifecycle:death", hash, source);
            _host.Dispatch(Event.PlayerDeath, WrapPlayer(player), WrapPlayer(source), hash);
        };
        events.OnPlayerDamage += (player, _, health, armour, _) =>
        {
            if (Authorized(player)) _host.Dispatch(Event.PlayerDamage, WrapPlayer(player), (float)health, (float)armour);
        };
        events.OnPlayerWeaponChange += (player, oldWeapon, weapon) =>
        {
            if (Authorized(player)) _host.Dispatch(Event.PlayerWeaponSwitch, WrapPlayer(player),
                unchecked((WeaponHash)(uint)oldWeapon), unchecked((WeaponHash)(uint)weapon));
        };
        events.OnPlayerPickup += (player, pickup) =>
        {
            if (Authorized(player)) _host.Dispatch(Event.PlayerPickup, WrapPlayer(player), EntityFactory.Wrap(pickup));
        };
        events.OnPlayerEnteringVehicle += (player, vehicle, seat) =>
        {
            if (Authorized(player)) _host.Dispatch(Event.PlayerEnterVehicleAttempt,
                WrapPlayer(player), WrapVehicle(vehicle), checked((sbyte)(seat - 1)));
        };
        events.OnPlayerEnteredVehicle += (player, vehicle, seat) =>
        {
            _exits.Remove(player);
            if (Authorized(player)) _host.Dispatch(Event.PlayerEnterVehicle,
                WrapPlayer(player), WrapVehicle(vehicle), checked((sbyte)(seat - 1)));
        };
        events.OnPlayerLeftVehicle += (player, vehicle, _) =>
        {
            _exits.Remove(player);
            if (Authorized(player)) _host.Dispatch(Event.PlayerExitVehicle, WrapPlayer(player), WrapVehicle(vehicle));
        };
        events.OnPlayerChangedVehicleSeat += (player, vehicle, _, seat) =>
        {
            _exits.Remove(player);
            if (!Authorized(player)) return;
            _host.Dispatch(Event.PlayerExitVehicle, WrapPlayer(player), WrapVehicle(vehicle));
            _host.Dispatch(Event.PlayerEnterVehicle, WrapPlayer(player), WrapVehicle(vehicle), checked((sbyte)(seat - 1)));
        };
        events.OnVehicleDamage += (vehicle, _, body, extra, engine, _, _) =>
        {
            if (_running) _host.Dispatch(Event.VehicleDamage, WrapVehicle(vehicle), (float)(body + extra), (float)engine);
        };
        events.OnVehicleDestroy += vehicle => { if (_running) _host.Dispatch(Event.VehicleDeath, WrapVehicle(vehicle)); };
        events.OnVehicleSiren += (vehicle, active) =>
        {
            if (_running) _host.Dispatch(Event.VehicleSirenToggle, WrapPlayer(vehicle.NetworkOwner), WrapVehicle(vehicle), active);
        };
        events.OnVehicleHorn += (vehicle, player, active) =>
        {
            if (Authorized(player)) _host.Dispatch(Event.VehicleHornToggle, WrapPlayer(player), WrapVehicle(vehicle), active);
            return true;
        };
        events.OnVehicleAttach += (vehicle, trailer) =>
        {
            if (_running) _host.Dispatch(Event.VehicleTrailerChange, WrapVehicle(vehicle), WrapVehicle(trailer));
        };
        events.OnVehicleDetach += (vehicle, _) =>
        {
            if (_running) _host.Dispatch(Event.VehicleTrailerChange, WrapVehicle(vehicle), null);
        };
        events.OnBaseObjectCreate += value =>
        {
            if (_running && _host.Handles(Event.EntityCreated))
                _host.Dispatch(Event.EntityCreated, EntityFactory.Wrap(value));
        };
        events.OnBaseObjectRemove += value =>
        {
            try
            {
                if (_running && _host.Handles(Event.EntityDeleted))
                    _host.Dispatch(Event.EntityDeleted, EntityFactory.Wrap(value));
            }
            finally { EntityFactory.Forget(value); }
        };
        events.OnEntityModelChange += (entity, previous, _) =>
        {
            if (_running && _host.Handles(Event.EntityModelChange))
                _host.Dispatch(Event.EntityModelChange, EntityFactory.Wrap(entity), previous);
        };
        events.OnEntityEnterColshape += (shape, entity) =>
        {
            if (entity is not IPlayer player || !Authorized(player)) return;
            var area = EntityFactory.Wrap<ColShape>(shape);
            area.RaiseEnter(WrapPlayer(player));
            _host.Dispatch(Event.PlayerEnterColshape, area, WrapPlayer(player));
        };
        events.OnEntityLeaveColshape += (shape, entity) =>
        {
            if (entity is not IPlayer player || !Authorized(player)) return;
            var area = EntityFactory.Wrap<ColShape>(shape);
            area.RaiseExit(WrapPlayer(player));
            _host.Dispatch(Event.PlayerExitColshape, area, WrapPlayer(player));
        };
        events.OnAnyResourceStart += resource => { if (_running) _host.Dispatch(Event.ResourceStartEx, resource.Name); };
        events.OnAnyResourceStop += resource => { if (_running) _host.Dispatch(Event.ResourceStopEx, resource.Name); };
        foreach (var name in _host.ServerEvents)
            if (name is Event.MapChange or Event.IncomingConnection or Event.PlayerDetonateStickies
                or Event.PlayerEnterCheckpoint or Event.PlayerExitCheckpoint or Event.VehicleDoorBreak
                or Event.VehicleWindowSmash or Event.VehicleTyreBurst or Event.FirstChanceException
                or Event.UnhandledException or Event.Invalid)
                Console.Error.WriteLine($"[RAGE] ServerEvent {name} has no MiNT adapter. Use a native resource handler.");
    }

    internal void Ready(IPlayer player, object[] arguments)
    {
        if (!_running || !player.Valid || arguments.Length != 0) return;
        if (_ready.Add(player))
        {
            try
            {
                var wrapped = WrapPlayer(player);
                wrapped.CaptureIdentity();
                foreach (var other in _ready)
                    if (!ReferenceEquals(other, player) && other.Valid)
                        player.Remote.Emit(Prefix + "lifecycle:join", other.Id, true);
                _host.Dispatch(Event.PlayerConnected, wrapped);
                if (!player.Valid) { _ready.Remove(player); return; }
                NAPI.World.ApplyTo(wrapped);
                Relay("join", player, player.Id);
            }
            catch
            {
                _ready.Remove(player);
                throw;
            }
        }
        // The client can send ready from both its initial timer and the spawn callback.
        player.Remote.Emit(Prefix + "ready");
    }

    private void Relay(string action, IPlayer subject, params object[] arguments)
    {
        foreach (var observer in _ready)
            if (!ReferenceEquals(observer, subject) && observer.Valid)
                observer.Remote.Emit(Prefix + "lifecycle:" + action, arguments);
    }

    private void Disconnected(IPlayer player, string reason, Mint.Server.Events.PlayerDisconnectSnapshot snapshot)
    {
        _exits.Remove(player);
        if (!_running || !_ready.Remove(player)) return;
        try
        {
            var wrapped = WrapPlayer(player);
            wrapped.DisconnectSnapshot = snapshot;
            try
            {
                Relay("quit", player, snapshot.Id, new Dictionary<string, object>
                {
                    ["name"] = snapshot.Name, ["position"] = snapshot.Position, ["rotation"] = snapshot.Rotation,
                    ["velocity"] = snapshot.Velocity, ["dimension"] = snapshot.Dimension, ["model"] = snapshot.Model,
                    ["health"] = snapshot.Health, ["maxHealth"] = snapshot.MaxHealth, ["armour"] = snapshot.Armor,
                    ["maxArmour"] = snapshot.MaxArmor, ["currentWeapon"] = snapshot.CurrentWeapon,
                    ["seat"] = snapshot.Seat, ["vehicleId"] = snapshot.VehicleId,
                    ["interior"] = snapshot.Interior, ["isDead"] = snapshot.IsDead
                });
            }
            finally { _host.Dispatch(Event.PlayerDisconnected, wrapped, DisconnectionType.Left, reason); }
        }
        finally { EntityFactory.Forget(player); }
    }

    internal void StartExit(IPlayer player, object[] args)
    {
        if (!Authorized(player) || args.Length != 3 || args[0] is not IVehicle vehicle || !vehicle.Valid
            || !ReferenceEquals(player.Vehicle, vehicle) || args[2] is not bool starting
            || args[1] is not (int or long) || Convert.ToInt64(args[1]) != player.Seat - 1) return;
        var seat = player.Seat;
        var now = Environment.TickCount64;
        if (_exits.TryGetValue(player, out var previous) && ReferenceEquals(previous.Vehicle, vehicle) && previous.Seat == seat)
        {
            if (!starting) { _exits[player] = previous with { Active = false }; return; }
            if (previous.Active || now - previous.When < 250) return;
        }
        if (!starting) return;
        _exits[player] = (vehicle, seat, true, now);
        _host.Dispatch(Event.PlayerExitVehicleAttempt, WrapPlayer(player), WrapVehicle(vehicle));
    }

    internal async Task Chat(IPlayer player, object[] args, bool command, CancellationToken cancellation)
    {
        if (cancellation.IsCancellationRequested || !Authorized(player) || args.Length is < 1 or > 2
            || args[0] is not string text || string.IsNullOrWhiteSpace(text) || text.Contains('\0')
            || text.Length > 4096 || (args.Length == 2 && (command || args[1] is not bool))) return;
        var literal = args.Length == 2 && args[1] is true;
        var wrapped = WrapPlayer(player);
        if (!command && (literal || !text.StartsWith('/')))
        {
            if (!literal || text.Length <= 256) _host.Dispatch(Event.ChatMessage, wrapped, text);
            return;
        }
        try
        {
            if (!await _host.ExecuteCommand(wrapped, text, AuthorizeCommand) && NAPI.Server.UseDefaultCommandMessages)
                NAPI.Chat.SendChatMessageToPlayer(wrapped, NAPI.Server.CommandErrorMessage);
        }
        catch (ArgumentException)
        {
            if (Authorized(player) && NAPI.Server.UseDefaultCommandMessages)
                NAPI.Chat.SendChatMessageToPlayer(wrapped, "Invalid command arguments.");
        }
        catch (Exception error) { OnHandlerError("command", error); }
    }
}
