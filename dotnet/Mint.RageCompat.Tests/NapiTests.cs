using System.Reflection;
using GTANetworkAPI;
using Mint.Server.Players;
using Mint.Server.Players.Appearance;
using Mint.Server.Players.Remote;
using Mint.Server.Vehicles;
using Mint.Server.Vehicles.Appearance;
using Mint.Server.Vehicles.Wheels;
using Mint.Server.World.ColShapes;
using Player = GTANetworkAPI.Player;
using Vehicle = GTANetworkAPI.Vehicle;
using ColShape = GTANetworkAPI.ColShape;
using Vector3 = GTANetworkAPI.Vector3;
using MintVector = Mint.Server.Shared.Vector3;
using Mint.Server.Events;

static class NapiTests
{
    public static void Run()
    {
        Scheduler();
        using var session = new RageScriptHost();
        Check(NAPI.Server.UseDefaultCommandMessages && NAPI.Server.CommandErrorMessage == "Unknown command.", "command defaults reset");
        Check(NAPI.Server.BanPlayer == null, "ban handler reset");
        Check(NAPI.Util.VehicleNameToModel("adder") == VehicleHash.Adder, "vehicle hash");
        Check((int)VehicleSeat.Driver == 0 && (int)VehicleSeat.ExtraSeat12 == 15, "seat mapping");
        Check(NAPI.Util.FromJson<int[]>("[3,7]").SequenceEqual([3,7]), "JSON");
        var native = Mock<IPlayer>(out var playerState);
        playerState.Values["Id"] = 1u;
        playerState.Values["Valid"] = true;
        playerState.Values["Health"] = (ushort)93;
        var player = EntityFactory.Wrap<Player>(native);
        playerState.Values["Name"] = "Offline";
        playerState.Values["SocialId"] = "offline";
        playerState.Values["SocialClubName"] = "";
        playerState.Values["HwidHash"] = "";
        playerState.Values["Ip"] = "127.0.0.1";
        player.CaptureIdentity();
        Check(player.Name == "Offline", "offline connection can cache its identity");
        Throws<InvalidOperationException>(() => _ = player.SocialClubId);
        Check(NAPI.Player.GetPlayerFromHandle(player.Handle) == player && NAPI.Player.GetPlayerFromHandle(default) == null, "handle resolution");
        Check(NAPI.Player.GetPlayerHealth(player) == 93, "health");
        var pos = new Vector3(1, 2, 3);
        NAPI.Entity.SetEntityPosition(player, pos);
        NAPI.Entity.SetEntityRotation(player, new Vector3(0, 0, 90));
        NAPI.Entity.SetEntityDimension(player, NAPI.GlobalDimension);
        Check(player.Position == pos && Math.Abs(player.Rotation.Z - 90) < 0.001f && (int)playerState.Values["Dimension"]! == int.MinValue, "entity transform");
        NAPI.Entity.SetEntityModel(player, -1);
        Check(player.Model == uint.MaxValue, "signed hash");
        var appearance = Mock<IPlayerAppearance>(out var looks);
        playerState.Values["Appearance"] = appearance;
        looks.Responses["SetClothes"] = _ => true;
        NAPI.Player.SetPlayerClothes(player, new Dictionary<int, ComponentVariation> { [4] = new(71, 2, 1) });
        Check(looks.LastCall!.Value.Arguments.SequenceEqual(new object[] { (byte)4, (ushort)71, (byte)2, (byte)1 }), "component palette");
        looks.Responses["SetFaceFeature"] = _ => false;
        Throws<InvalidOperationException>(() => NAPI.Player.SetPlayerFaceFeature(player, 1, 0.75f));
        playerState.Values["Remote"] = Mock<IPlayerRemote>(out var remote);
        string LastChatMessage()
        {
            var payload = remote.LastCall!.Value.Arguments;
            Check((string)payload[0]! == "mint:ragemp:platform:chat", "chat event");
            return (string)((object[])payload[1]!).Single();
        }
        player.SendChatMessage("!{#ff3333}Red ~h~~y~site~s~. ~INPUT_CONTEXT~");
        Check(LastChatMessage() == "!{#ff3333}Red !{#FFFF00}site!{#FFFFFF}. ~INPUT_CONTEXT~", "legacy chat colors");
        NAPI.Chat.SendChatMessageToPlayer(player, "Name", "~r~red~w~", oldColors: false);
        Check(LastChatMessage() == "Name: ~r~red~w~", "raw chat with oldColors disabled");
        NAPI.Chat.SendChatMessageToPlayer(player, "~g~Name", "~o~text");
        Check(LastChatMessage() == "!{#00FF00}Name: !{#FFA500}text", "legacy sender and message colors");
        NAPI.Notification.SendPictureNotificationToPlayer(player, "body", "picture", 1, 4, "sender", "subject");
        var args = remote.LastCall!.Value.Arguments;
        Check((string)args[0]! == "mint:ragemp:platform:pictureNotification" &&
            ((object[])args[1]!).SequenceEqual(new object[] { "picture", "sender", "subject", "body", true, 4 }), "picture notification order");
        Throws<NotSupportedException>(() => player.Ban());
        Throws<NotSupportedException>(() => player.OutgoingSyncDisabled = true);
        var banned = false;
        NAPI.Server.BanPlayer = (target, reason) => banned = target == player && reason == "reason";
        player.Ban("reason");
        Check(banned, "resource ban handler");

        var car = Mock<IVehicle>(out var vehicleState);
        vehicleState.Values["Id"] = 3u;
        vehicleState.Values["Valid"] = true;
        vehicleState.Values["Appearance"] = Mock<IVehicleAppearance>(out var paint);
        vehicleState.Values["Driver"] = native;
        var vehicle = EntityFactory.Wrap<Vehicle>(car);
        vehicleState.Values["Wheels"] = Mock<IVehicleWheels>(out var wheels);
        // A new vehicle has no readable WheelVariation until slot 23 is set.
        vehicle.WheelType = 0;
        Check(wheels.LastCall is { Name: "SetWheels" } initial &&
            initial.Arguments.SequenceEqual(new object[] { (byte)0, byte.MaxValue }), "stock wheels before first mod");
        paint.Responses["SetMod"] = _ => true;
        vehicle.SetMod(23, 7);
        vehicle.WheelType = 4;
        Check(wheels.LastCall!.Value.Arguments.SequenceEqual(new object[] { (byte)4, (byte)7 }), "retain front wheel mod");
        paint.Responses["SetMod"] = _ => false;
        Throws<InvalidOperationException>(() => vehicle.SetMod(23, 8));
        vehicle.WheelType = 5;
        Check(wheels.LastCall!.Value.Arguments.SequenceEqual(new object[] { (byte)5, (byte)7 }), "reject failed wheel change");
        vehicle.RemoveMod(52);
        vehicle.WheelType = 2;
        Check(wheels.LastCall!.Value.Arguments.SequenceEqual(new object[] { (byte)2, byte.MaxValue }), "reset wheel variation");
        Check(NAPI.Vehicle.GetVehicleDriver(vehicle) == player, "driver identity");
        Throws<NotSupportedException>(() => NAPI.Entity.SetEntityModel(vehicle, 1));
        NAPI.Vehicle.SetVehicleNumberPlate(vehicle, "ABCDEF1234");
        Check(NAPI.Vehicle.GetVehicleNumberPlate(vehicle) == "ABCDEF1234", "logical numberplate");
        NAPI.Vehicle.SetVehicleNeonColor(vehicle, 10, 11, 12);
        NAPI.Vehicle.SetVehicleNeonState(vehicle, true);
        Check(vehicle.NeonColor.Red == 10 && paint.LastCall!.Value.Arguments.SequenceEqual(new object[] { true, true, true, true }), "neon");
        var shape = Mock<IColShape>(out var shapeState);
        shapeState.Values["Id"] = 4u;
        shapeState.Values["Dimension"] = int.MinValue;
        shapeState.Responses["IsPointIn"] = a => (int)a[1]! == int.MinValue;
        var area = EntityFactory.Wrap<ColShape>(shape);
        Check(NAPI.ColShape.IsPointWithinColshape(area, pos), "global colshape dimension");
        CylinderPositions(area, shapeState);
        var pool = new RAGE.EntityPool<Player>(h => new Player(h), () => [native]);
        Check(pool.All.Single() == player && !ReferenceEquals(pool.All, pool.All), "live pool snapshots preserve wrapper identity");
        playerState.Values["Valid"] = false;
        // The runtime alone builds these snapshots, and the player is no longer a valid SDK object.
        var ctor = typeof(PlayerDisconnectSnapshot).GetConstructors(BindingFlags.Instance | BindingFlags.NonPublic).Single();
        player.DisconnectSnapshot = (PlayerDisconnectSnapshot)ctor.Invoke([
            1u, "Offline", new MintVector(9, 8, 7), new MintVector(0, 0, Math.PI), new MintVector(3, 2, 1),
            12, 34u, (ushort)15, (ushort)100, (ushort)16, (ushort)50, 17u, (ushort)20, 3u, 1, 0u, false
        ]);
        Check(!player.Exists && player.Name == "Offline" && player.Dimension == 12 && player.Model == 34 &&
            player.Position.X == 9 && Math.Abs(player.Rotation.Z - 180) < 0.001f && player.Velocity.X == 3 &&
            player.Health == 15 && player.Armor == 16 && player.VehicleSeat == 0 && player.IsInVehicle &&
            player.Vehicle == null && (uint)player.CurrentWeapon == 17, "disconnected player reads detached snapshot");
    }

    private static void CylinderPositions(ColShape shape, NativeProxy state)
    {
        state.Values["ColShapeType"] = ColShapeType.Cylinder;
        state.Responses["IsPointIn"] = args =>
        {
            var bottom = (MintVector)state.Values["Position"]!;
            var point = (MintVector)args[0]!;
            return (int)args[1]! == int.MinValue && point.X == bottom.X && point.Y == bottom.Y
                && point.Z >= bottom.Z && point.Z <= bottom.Z + (double)state.Values["Height"]!;
        };
        foreach (var height in new[] { 2f, 6f, 0.5f })
        {
            var center = new Vector3(10, 20, 35);
            var bounds = NAPI.ColShape.CylinderBounds(center, height);
            Check(bounds.Base == new MintVector(10, 20, 35 - height) && bounds.Height == 2 * height,
                "cylinder creation uses the base and full height");
            state.Values["Position"] = bounds.Base;
            state.Values["Height"] = bounds.Height;
            Check(NAPI.Entity.GetEntityPosition(shape) == center, "cylinder position exposes the center");
            var moved = new Vector3(-3, 4, -7);
            NAPI.Entity.SetEntityPosition(shape, moved);
            Check(shape.Position == moved && moved.Z == -7
                && (MintVector)state.Values["Position"]! == new MintVector(-3, 4, -7 - height),
                "moving a cylinder preserves its center without changing the input");
            foreach (var sign in new[] { -1, 1 })
            {
                var inside = new Vector3(-3, 4, -7 + sign * (height - 0.01f));
                var outside = new Vector3(-3, 4, -7 + sign * (height + 0.01f));
                Check(shape.IsPointWithin(inside), "point inside cylinder height");
                Check(!NAPI.ColShape.IsPointWithinColshape(shape, outside), "point outside cylinder height");
            }
        }
        foreach (var kind in new[] { ColShapeType.Sphere, ColShapeType.CheckpointCylinder })
        {
            state.Values["ColShapeType"] = kind;
            shape.Position = new Vector3(1, 2, 3);
            Check((MintVector)state.Values["Position"]! == new MintVector(1, 2, 3) && shape.Position.Z == 3,
                "non-cylinder and checkpoint positions keep the native origin");
        }
    }

    private static void Scheduler()
    {
        var errors = new List<string>();
        using var session = new RageScriptHost((name, error) => errors.Add(name));
        NAPI.Task.Run((Action)(() => throw new InvalidOperationException()));
        var mainThread = Environment.CurrentManagedThreadId;
        var worker = Task.Factory.StartNew(async () =>
        {
            await NAPI.Task.WaitForMainThread();
            return Environment.CurrentManagedThreadId;
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default).GetAwaiter().GetResult();
        Check(!worker.IsCompleted, "worker waits for a tick");
        session.Tick();
        Check(worker.IsCompletedSuccessfully && worker.Result == mainThread, "worker continuation uses server thread");
        Check(errors.SequenceEqual(["NAPI.Task.Run"]), "one failed task does not block subsequent work");
        var resumed = 0;
        var calls = 0;
        NAPI.Task.Run(async () =>
        {
            calls++;
            await NAPI.Task.WaitForMainThread();
            resumed = Environment.CurrentManagedThreadId;
            await NAPI.Task.WaitForMainThread(60_000);
            calls++;
        });
        session.Tick();
        Check(calls == 1 && resumed == 0, "yield within tick");
        session.Tick();
        Check(resumed == mainThread, "resume on server tick");
        Throws<ArgumentOutOfRangeException>(() => NAPI.Task.WaitForMainThread(-1));
        var pending = NAPI.Task.WaitForMainThread(60_000);
        NAPI.Server.SetCommandErrorMessage("custom");
        NAPI.Server.SetGlobalDefaultCommandMessages(false);
        NAPI.Server.BanPlayer = (_, _) => throw new InvalidOperationException("stale");
        session.Dispose();
        Check(pending.IsCanceled && calls == 1, "stop cancels all pending waits");
        Throws<InvalidOperationException>(() => NAPI.Task.WaitForMainThread());
    }

    private static T Mock<T>(out NativeProxy proxy) where T : class
    {
        var value = DispatchProxy.Create<T, NativeProxy>();
        proxy = (NativeProxy)(object)value;
        return value;
    }

    private static void Check(bool matched, string scenario)
    {
        if (!matched) throw new InvalidOperationException(scenario);
    }

    private static void Throws<T>(Action callback) where T : Exception
    {
        try { callback(); }
        catch (T) { return; }
        throw new InvalidOperationException("Expected " + typeof(T).Name);
    }
}
