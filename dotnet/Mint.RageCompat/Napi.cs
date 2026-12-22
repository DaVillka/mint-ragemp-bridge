using GTANetworkMethods;
using G = GTANetworkAPI;
using M = Mint.Server.Server;
using MVector = Mint.Server.Shared.Vector3;
using Newtonsoft.Json;

namespace GTANetworkAPI;

public static class NAPI
{
    public const uint GlobalDimension = uint.MaxValue;
    public static void Initialize(Action<string, Exception> onError = null)
    {
        Shutdown();
        ServerScheduler.Initialize(onError);
    }
    public static void Shutdown()
    {
        ServerScheduler.Shutdown();
        World.Reset();
        Server.Reset();
        VehicleModelCatalog.Initialize();
    }
    public static void Tick() => ServerScheduler.Tick();

    internal static MVector Position(G.Vector3 value) => new(value.X, value.Y, value.Z);
    internal static MVector Rotation(G.Vector3 value) => Position(value) * (Math.PI / 180);
    internal static int Dimension(uint value) => value == GlobalDimension ? int.MinValue : checked((int)value);
    internal static Mint.Server.Shared.Rgba Rgba(G.Color color) => G.Entity.ToMint(color);
    internal static object ConvertArgument(object value) => EntityFactory.ToNative(value);
    internal static object[] Arguments(object[] values)
    {
        ArgumentNullException.ThrowIfNull(values);
        if (values.Length == 0) return Array.Empty<object>();
        var result = new object[values.Length];
        for (var i = 0; i < values.Length; ++i) result[i] = ConvertArgument(values[i]);
        return result;
    }

    public static class Task
    {
        public static void Run(Action task, long delayTime = 0) => ServerScheduler.Run(task, delayTime);
        public static void Run(Func<System.Threading.Tasks.Task> task, long delayTime = 0) => ServerScheduler.Run(task, delayTime);
        public static System.Threading.Tasks.Task<object> WaitForMainThread(long delayTime = 0) =>
            ServerScheduler.WaitForMainThread(delayTime);
    }

    public static class Util
    {
        public static uint GetHashKey(string input) => Mint.Server.Shared.GameHash.Compute(input);
        public static G.PedHash PedNameToModel(string name) => (G.PedHash)GetHashKey(name);
        public static G.VehicleHash VehicleNameToModel(string modelName) => (G.VehicleHash)GetHashKey(modelName);
        public static string ToJson(object data) => JsonConvert.SerializeObject(data);
        public static dynamic FromJson(string json) => JsonConvert.DeserializeObject(json);
        public static T FromJson<T>(string json) => JsonConvert.DeserializeObject<T>(json);
        public static T FromJson<T>(object json) => json switch
        {
            string text => FromJson<T>(text),
            Newtonsoft.Json.Linq.JToken token => token.ToObject<T>(),
            _ => FromJson<T>(ToJson(json))
        };
        public static void ConsoleOutput(string text) => Console.WriteLine(text);
        public static void ConsoleOutput(string text, params object[] args) => Console.WriteLine(text, args);
    }

    public static class Server
    {
        internal static bool UseDefaultCommandMessages { get; private set; } = true;
        internal static string CommandErrorMessage { get; private set; } = "Unknown command.";
        /// <summary>Resource-owned permanent ban and disconnect policy. An unconfigured ban fails explicitly.</summary>
        public static Action<G.Player, string> BanPlayer { get; set; }
        internal static void Reset()
        {
            UseDefaultCommandMessages = true;
            CommandErrorMessage = "Unknown command.";
            BanPlayer = null;
        }
        public static int GetMaxPlayers() => checked((int)M.Configuration.Current.Players);
        public static void SetGlobalDefaultCommandMessages(bool value) => UseDefaultCommandMessages = value;
        public static void SetCommandErrorMessage(string msg) => CommandErrorMessage = msg ?? throw new ArgumentNullException(nameof(msg));
        private static void RequireDisabled(bool value) { if (value) throw new NotSupportedException("Implement spawning and chat in your resource."); }
        public static void SetAutoRespawnAfterDeath(bool value) => RequireDisabled(value);
        public static void SetAutoSpawnOnConnect(bool value) => RequireDisabled(value);
        public static void SetGlobalServerChat(bool value) => RequireDisabled(value);
    }

    public static class Pools
    {
        public static List<G.Ped> GetAllPeds() => M.World.Peds.All.Select(EntityFactory.Wrap<G.Ped>).ToList();
        public static List<G.Player> GetAllPlayers() => M.World.Players.All.Select(value => (G.Player)EntityFactory.Wrap(value)).ToList();
        public static List<G.Vehicle> GetAllVehicles() => M.World.Vehicles.All.Select(value => (G.Vehicle)EntityFactory.Wrap(value)).ToList();
        public static List<G.ColShape> GetAllColShapes() => M.World.ColShapes.All.Select(value => (G.ColShape)EntityFactory.Wrap(value)).ToList();
    }

    public static class Entity
    {
        public static T GetEntityFromHandle<T>(G.NetHandle handle) where T : G.Entity => (T)EntityFactory.Wrap(handle.Native);
        public static uint GetEntityDimension(G.NetHandle handle) => EntityFactory.Wrap(handle.Native).Dimension;
        public static G.Vector3 GetEntityPosition(G.NetHandle handle) => EntityFactory.Wrap(handle.Native).Position;
        public static G.Vector3 GetEntityRotation(G.NetHandle handle) => EntityFactory.Wrap(handle.Native).Rotation;
        public static void SetEntityDimension(G.NetHandle entity, uint dimension) => EntityFactory.Wrap(entity.Native).Dimension = dimension;
        public static void SetEntityPosition(G.NetHandle netHandle, G.Vector3 newPosition) => EntityFactory.Wrap(netHandle.Native).Position = newPosition;
        public static void SetEntityRotation(G.NetHandle netHandle, G.Vector3 newRotation) => EntityFactory.Wrap(netHandle.Native).Rotation = newRotation;
        public static void SetEntityModel(G.NetHandle handle, int modelHash) => SetEntityModel(handle, unchecked((uint)modelHash));
        public static void SetEntityModel(G.NetHandle handle, uint modelHash)
        {
            if (EntityFactory.Wrap(handle.Native) is G.Player player) player.SetSkin(modelHash);
            else throw new NotSupportedException("MiNT only supports changing player models in place. Recreate this entity on the server and update its references.");
        }
        public static void DeleteEntity(G.NetHandle handle) => EntityFactory.Wrap(handle.Native).Delete();
    }

    public static class Data
    {
        public static string[] GetAllEntityData(G.Entity entity) => entity.Native.GetAllDataKeys().ToArray();
        public static string[] GetAllEntitySharedData(G.Entity entity) => entity.Native.SyncedMetadata.Keys;
        public static void SetEntityData(G.Entity entity, string key, object value) => entity.SetData(key, value);
        public static void SetEntitySharedData(G.Entity entity, string key, object value) => entity.SetSharedData(key, value);
        public static void SetEntitySharedData(G.Entity entity, Dictionary<string, object> value) => entity.SetSharedData(value);
    }

    public static class ClientEvent
    {
        public static void TriggerClientEvent(G.Player player, string eventName, params object[] args) => player.NativePlayer.Remote.Emit(eventName, Arguments(args));
        public static void TriggerClientEventForAll(string eventName, params object[] args) => M.Events.EmitAllClients(eventName, Arguments(args));
        public static void TriggerClientEventToPlayers(G.Player[] players, string eventName, params object[] args)
        {
            if (players.Length == 0) return;
            var payload = Arguments(args);
            foreach (var player in players) player.NativePlayer.Remote.Emit(eventName, payload);
        }
        public static void TriggerClientEventInRange(G.Vector3 pos, float range, string eventName, params object[] args)
        {
            object[] payload = null;
            foreach (var native in M.World.Players.All)
                if (EntityFactory.Wrap<G.Player>(native).Position.DistanceTo(pos) <= range)
                    native.Remote.Emit(eventName, payload ??= Arguments(args));
        }
        public static void TriggerClientEventInDimension(uint dimension, string eventName, params object[] args)
        {
            object[] payload = null;
            foreach (var native in M.World.Players.All)
                if (EntityFactory.Wrap<G.Player>(native).Dimension == dimension)
                    native.Remote.Emit(eventName, payload ??= Arguments(args));
        }
    }

    public static class Chat
    {
        private static string FormatMessage(string message, bool oldColors)
        {
            if (!oldColors || string.IsNullOrEmpty(message) || !message.Contains('~')) return message;
            // Both the bridge chat and RAGE custom chat pages understand !{#RRGGBB}.
            // They have no separate highlight toggle. Never inject HTML into chat.
            return System.Text.RegularExpressions.Regex.Replace(message, "~[rgbypocmuwsh]~", match => match.Value switch
            {
                "~r~" => "!{#FF0000}",
                "~g~" => "!{#00FF00}",
                "~b~" => "!{#0000FF}",
                "~y~" => "!{#FFFF00}",
                "~p~" => "!{#800080}",
                "~o~" => "!{#FFA500}",
                "~c~" => "!{#C0C0C0}",
                "~m~" => "!{#808080}",
                "~u~" => "!{#000000}",
                "~w~" or "~s~" => "!{#FFFFFF}",
                "~h~" => "",
                _ => match.Value
            });
        }

        public static void SendChatMessageToAll(string message, bool oldColors = true) =>
            ClientEvent.TriggerClientEventForAll("mint:ragemp:platform:chat", FormatMessage(message, oldColors));
        public static void SendChatMessageToAll(string sender, string message, bool oldColors = true) => SendChatMessageToAll(sender + ": " + message, oldColors);
        public static void SendChatMessageToPlayer(G.Player player, string message, bool oldColors = true) =>
            ClientEvent.TriggerClientEvent(player, "mint:ragemp:platform:chat", FormatMessage(message, oldColors));
        public static void SendChatMessageToPlayer(G.Player player, string sender, string message, bool oldColors = true) => SendChatMessageToPlayer(player, sender + ": " + message, oldColors);
    }

    public static class Notification
    {
        public static void SendNotificationToPlayer(G.Player player, string message, bool flashing = false) =>
            player.SendNotification(message, flashing);
        public static void SendPictureNotificationToPlayer(G.Player player, string body, string pic, int flash, int iconType, string sender, string subject) =>
            player.SendPictureNotificationToPlayer(body, pic, flash, iconType, sender, subject);
    }

    public static class Player
    {
        public static G.Player GetPlayerFromHandle(G.NetHandle handle) =>
            handle.Type == G.EntityType.Player && handle.TryResolve() is Mint.Server.Players.IPlayer { Valid: true } player
                ? EntityFactory.Wrap<G.Player>(player) : null;
        public static G.Player GetPlayerFromName(string name) =>
            M.World.Players.All.Select(EntityFactory.Wrap<G.Player>).FirstOrDefault(player =>
                string.Equals(player.Name, name, StringComparison.OrdinalIgnoreCase));
        public static List<G.Player> GetPlayersInRadiusOfPosition(double radius, G.Vector3 position)
        {
            ArgumentNullException.ThrowIfNull(position);
            if (!double.IsFinite(radius) || radius < 0) throw new ArgumentOutOfRangeException(nameof(radius));
            var squared = radius * radius;
            return M.World.Players.All.Select(EntityFactory.Wrap<G.Player>)
                .Where(player => player.Position.DistanceToSquared(position) <= squared).ToList();
        }
        public static int GetPlayerHealth(G.Player player) => player.Health;
        public static void SetPlayerFaceFeature(G.Player player, int id, float scale) => player.SetFaceFeature(id, scale);
        public static void SetPlayerHeadBlend(G.Player player, G.HeadBlend headblend) => player.HeadBlend = headblend;
        public static void SetPlayerHeadOverlay(G.Player player, int overlayId, G.HeadOverlay headOverlay) => player.SetHeadOverlay(overlayId, headOverlay);
        public static void SetPlayerClothes(G.Player player, int slot, int drawable, int texture) => player.SetClothes(slot, drawable, texture);
        public static void SetPlayerClothes(G.Player player, Dictionary<int, G.ComponentVariation> clothes)
        {
            ArgumentNullException.ThrowIfNull(clothes);
            foreach (var (slot, item) in clothes) player.SetClothes(slot, item.Drawable, item.Texture, item.Palette);
        }
        public static void SetPlayerAccessory(G.Player player, int slot, int drawable, int texture) => player.SetAccessories(slot, drawable, texture);
        public static void ClearPlayerAccessory(G.Player player, int slot) => player.ClearAccessory(slot);
        public static bool IsPlayerInAnyVehicle(G.Player player) => player.NativePlayer.Vehicle != null;
        public static void SpawnPlayer(G.Player player, G.Vector3 pos, float heading = 0) { player.Spawn(pos); player.Heading = heading; }
        public static void SetPlayerHealth(G.Player player, int health) => player.Health = health;
        public static void KickPlayer(G.Player player, string reason = "") => player.Kick(reason);
        public static void SetPlayerEyeColor(G.Player player, byte color) => player.NativePlayer.Appearance.SetEyeColor(color);
        public static void SetPlayerHairColor(G.Player player, byte color, byte highlightColor)
        {
            player.NativePlayer.Appearance.HairColor = color;
            player.NativePlayer.Appearance.HairHighlightColor = highlightColor;
        }
        public static void GivePlayerWeapon(G.Player player, G.WeaponHash weaponHash, int ammo) => player.GiveWeapon(weaponHash, ammo);
        public static void GivePlayerWeapon(G.Player player, uint weaponHash, int ammo) => GivePlayerWeapon(player, (G.WeaponHash)weaponHash, ammo);
        public static void RemovePlayerWeapon(G.Player player, G.WeaponHash weapon) => player.RemoveWeapon(weapon);
        public static void RemovePlayerWeapon(G.Player player, uint weapon) => RemovePlayerWeapon(player, (G.WeaponHash)weapon);
        public static void RemoveAllPlayerWeapons(G.Player player) => player.RemoveAllWeapons();
        public static void PlayPlayerAnimation(G.Player player, int flag, string animDict, string animName, float speed = 8) =>
            player.NativePlayer.Actions.PlayAnimation(animDict, animName, speed, -speed, -1, flag, 0, false, 0, false);
        public static void StopPlayerAnimation(G.Player player) => player.NativePlayer.Actions.ClearTasks();
    }

    public static class World
    {
        private static uint weather = (uint)Mint.Server.Players.Actions.WeatherType.Clear;
        private static (int Hour, int Minute, int Second) time = (12, 0, 0);
        private static readonly Dictionary<string, bool> Ipls = new();
        private static readonly List<(uint Model, G.Vector3 Position, float Radius)> Hidden = new();
        internal static void Reset()
        {
            weather = (uint)Mint.Server.Players.Actions.WeatherType.Clear;
            time = (12, 0, 0);
            Ipls.Clear();
            Hidden.Clear();
        }
        internal static uint ParseWeather(string value)
        {
            if (!Enum.TryParse<Mint.Server.Players.Actions.WeatherType>(value, true, out var parsed) || !Enum.IsDefined(parsed))
                throw new ArgumentException("Unknown GTA weather", nameof(value));
            return (uint)parsed;
        }
        public static void SetWeather(string value)
        {
            weather = ParseWeather(value);
            foreach (var player in Pools.GetAllPlayers()) player.NativePlayer.Actions.SetWeather(weather);
        }
        public static void SetWeather(G.Weather value) => SetWeather(value.ToString());
        public static void SetTime(int hours, int minutes, int seconds)
        {
            if (hours is < 0 or > 23 || minutes is < 0 or > 59 || seconds is < 0 or > 59)
                throw new ArgumentOutOfRangeException(nameof(hours), "Time must use a 24-hour clock");
            time = (hours, minutes, seconds);
            foreach (var player in Pools.GetAllPlayers()) SetPlayerTime(player);
        }
        private static void SetPlayerTime(G.Player player) => player.NativePlayer.Actions.SetDateTime(0, 0, 2026, time.Hour, time.Minute, time.Second);
        public static void RequestIpl(string name) { Ipls[name] = true; ClientEvent.TriggerClientEventForAll("mint:ragemp:platform:ipl", name, true); }
        public static void RemoveIpl(string name) { Ipls[name] = false; ClientEvent.TriggerClientEventForAll("mint:ragemp:platform:ipl", name, false); }
        public static void DeleteWorldProp(uint modelHash, G.Vector3 position, float radius)
        {
            Hidden.Add((modelHash, position, radius));
            ClientEvent.TriggerClientEventForAll("mint:ragemp:platform:hideProp", modelHash, position, radius);
        }
        public static void DeleteWorldProp(int modelHash, G.Vector3 position, float radius) => DeleteWorldProp(unchecked((uint)modelHash), position, radius);
        public static void ApplyTo(G.Player player)
        {
            player.NativePlayer.Actions.SetWeather(weather);
            SetPlayerTime(player);
            foreach (var (name, enabled) in Ipls) ClientEvent.TriggerClientEvent(player, "mint:ragemp:platform:ipl", name, enabled);
            foreach (var (model, position, radius) in Hidden) ClientEvent.TriggerClientEvent(player, "mint:ragemp:platform:hideProp", model, position, radius);
        }
    }

    public static class ColShape
    {
        public static G.ColShape Create2DColShape(float x, float y, float width, float height, uint dimension = GlobalDimension) =>
            EntityFactory.Wrap<G.ColShape>(M.World.ColShapes.CreateRectangle(new(x, y), new(x + width, y + height), Dimension(dimension), true));
        public static G.ColShape Create3DColShape(G.Vector3 start, G.Vector3 end, uint dimension = GlobalDimension) =>
            EntityFactory.Wrap<G.ColShape>(M.World.ColShapes.CreateCuboid(Position(start), Position(end), Dimension(dimension), true));
        public static bool IsPointWithinColshape(G.ColShape shape, G.Vector3 point) => shape.IsPointWithin(point);
        public static G.ColShape CreatCircleColShape(float x, float y, float range, uint dimension = GlobalDimension) =>
            (G.ColShape)EntityFactory.Wrap(M.World.ColShapes.CreateCircle(new(x, y, 0), range, Dimension(dimension), true));
        public static G.ColShape CreateSphereColShape(G.Vector3 position, float range, uint dimension = GlobalDimension) =>
            (G.ColShape)EntityFactory.Wrap(M.World.ColShapes.CreateSphere(Position(position), range, Dimension(dimension), true));
        // RAGE extends by height above and below the center. MiNT takes the base and full height.
        internal static (MVector Base, double Height) CylinderBounds(G.Vector3 center, float height) =>
            (Position(center) - MVector.UnitZ * height, 2d * height);
        public static G.ColShape CreateCylinderColShape(G.Vector3 position, float range, float height, uint dimension = GlobalDimension)
        {
            var bounds = CylinderBounds(position, height);
            return EntityFactory.Wrap<G.ColShape>(M.World.ColShapes.CreateCylinder(
                bounds.Base, range, bounds.Height, Dimension(dimension), true));
        }
        public static void DeleteColShape(G.ColShape shape) => shape.Delete();
    }

    public static class Object
    {
        public static G.Object CreateObject(uint model, G.Vector3 pos, G.Vector3 rot, byte alpha = 255, uint dimension = GlobalDimension) =>
            (G.Object)EntityFactory.Wrap(M.World.Objects.Create(model, Position(pos), Rotation(rot), alpha, dimension: Dimension(dimension)));
        public static G.Object CreateObject(int model, G.Vector3 pos, G.Vector3 rot, byte alpha = 255, uint dimension = GlobalDimension) => CreateObject(unchecked((uint)model), pos, rot, alpha, dimension);
    }

    public static class Ped
    {
        public static G.Ped CreatePed(G.PedHash model, G.Vector3 pos, float heading, uint dimension = GlobalDimension) => CreatePed((uint)model, pos, heading, dimension);
        public static G.Ped CreatePed(uint model, G.Vector3 pos, float heading, uint dimension = GlobalDimension) =>
            (G.Ped)EntityFactory.Wrap(M.World.Peds.Create(model, Position(pos), new(0, 0, heading * Math.PI / 180), dimension: Dimension(dimension)));
        public static G.Ped CreatePed(uint model, G.Vector3 pos, float heading, bool dynamic = false, bool invincible = false, bool frozen = false, bool controlLocked = true, uint dimension = GlobalDimension)
        {
            var native = M.World.Peds.Create(model, Position(pos), new(0, 0, heading * Math.PI / 180), dimension: Dimension(dimension), isStatic: !dynamic);
            native.SyncedMetadata.Set("mint:ragemp:platform:pedFlags", new object[] { dynamic, invincible, frozen, controlLocked });
            return (G.Ped)EntityFactory.Wrap(native);
        }
    }

    public static class Blip
    {
        public static G.Blip CreateBlip(uint sprite, G.Vector3 position, float scale, byte color, string name = "", byte alpha = 255, float drawDistance = 0, bool shortRange = false, short rotation = 0, uint dimension = GlobalDimension)
        {
            var native = M.World.Blips.CreatePointBlip(Position(position), true, Dimension(dimension));
            native.Sprite = sprite; native.Scale = scale; native.Color = color; native.Name = name;
            native.Alpha = alpha; native.ShortRange = shortRange; native.Heading = rotation;
            // shortcut: MiNT has no per-blip draw range; retain it for a client-side visual implementation.
            native.SyncedMetadata.Set("mint:ragemp:platform:blipDrawDistance", drawDistance);
            return (G.Blip)EntityFactory.Wrap(native);
        }
        public static G.Blip CreateBlip(int sprite, G.Vector3 position, float scale, byte color, string name = "", byte alpha = 255, float drawDistance = 0, bool shortRange = false, short rotation = 0, uint dimension = GlobalDimension) => CreateBlip(checked((uint)sprite), position, scale, color, name, alpha, drawDistance, shortRange, rotation, dimension);
        public static G.Blip CreateBlip(G.Vector3 pos, float range, uint dimension = GlobalDimension) => (G.Blip)EntityFactory.Wrap(M.World.Blips.CreateRadiusBlip(Position(pos), range, true, Dimension(dimension)));
        public static G.Blip CreateBlip(G.Vector3 pos, uint dimension = GlobalDimension) => (G.Blip)EntityFactory.Wrap(M.World.Blips.CreatePointBlip(Position(pos), true, Dimension(dimension)));
        public static void SetBlipTransparency(G.NetHandle blip, int alpha) => ((G.Blip)EntityFactory.Wrap(blip.Native)).Transparency = alpha;
    }

    public static class Marker
    {
        public static G.Marker CreateMarker(int markerType, G.Vector3 pos, G.Vector3 dir, G.Vector3 rot, float scale, G.Color color, bool bobUpAndDown = false, uint dimension = GlobalDimension)
        {
            var native = M.World.Markers.Create((Mint.Server.World.Markers.MarkerType)markerType, Position(pos), Rgba(color), Dimension(dimension));
            native.Direction = Position(dir); native.Rotation = Position(rot); native.Scale = new(scale, scale, scale); native.IsBobUpDown = bobUpAndDown;
            return (G.Marker)EntityFactory.Wrap(native);
        }
        public static G.Marker CreateMarker(uint markerType, G.Vector3 pos, G.Vector3 dir, G.Vector3 rot, float scale, G.Color color, bool bobUpAndDown = false, uint dimension = GlobalDimension) => CreateMarker(checked((int)markerType), pos, dir, rot, scale, color, bobUpAndDown, dimension);
        public static G.Marker CreateMarker(G.MarkerType markerType, G.Vector3 pos, G.Vector3 dir, G.Vector3 rot, float scale, G.Color color, bool bobUpAndDown = false, uint dimension = GlobalDimension) => CreateMarker((int)markerType, pos, dir, rot, scale, color, bobUpAndDown, dimension);
    }

    public static class TextLabel
    {
        public static G.TextLabel CreateTextLabel(string text, G.Vector3 pos, float range, float size, int font, G.Color color, bool entitySeethrough = false, uint dimension = GlobalDimension)
        {
            var native = M.World.TextLabels.Create(text, "Inter", 32, size, Position(pos), default, Rgba(color), 0, default, Dimension(dimension), checked((uint)Math.Ceiling(range)), faceCamera: true);
            // Match the JS bridge's embedded font and retain the original GTA font ID.
            native.SyncedMetadata.Set("mint:ragemp:platform:labelFont", font);
            var label = (G.TextLabel)EntityFactory.Wrap(native);
            label.Seethrough = entitySeethrough;
            return label;
        }
    }

    public static class Vehicle
    {
        public static G.Entity GetVehicleDriver(G.NetHandle vehicle) => EntityFactory.Wrap(vehicle.Entity<G.Vehicle>().NativeVehicle.Driver);
        public static string GetVehicleNumberPlate(G.NetHandle vehicle) => vehicle.Entity<G.Vehicle>().NumberPlate;
        public static void SetVehicleNeonColor(G.NetHandle vehicle, int r, int g, int b) => vehicle.Entity<G.Vehicle>().NeonColor = new G.Color(r, g, b);
        public static void SetVehicleNeonState(G.NetHandle vehicle, bool turnedOn) => vehicle.Entity<G.Vehicle>().Neons = turnedOn;
        public static G.Vehicle CreateVehicle(uint model, G.Vector3 pos, float rot, int color1, int color2, string numberPlate = "", byte alpha = 255, bool locked = false, bool engine = true, uint dimension = 0) => CreateVehicle(model, pos, new G.Vector3(0, 0, rot), color1, color2, numberPlate, alpha, locked, engine, dimension);
        public static G.Vehicle CreateVehicle(G.VehicleHash model, G.Vector3 pos, float rot, int color1, int color2, string numberPlate = "", byte alpha = 255, bool locked = false, bool engine = true, uint dimension = 0) => CreateVehicle((uint)model, pos, rot, color1, color2, numberPlate, alpha, locked, engine, dimension);
        public static G.Vehicle CreateVehicle(int model, G.Vector3 pos, float rot, int color1, int color2, string numberPlate = "", byte alpha = 255, bool locked = false, bool engine = true, uint dimension = 0) => CreateVehicle(unchecked((uint)model), pos, rot, color1, color2, numberPlate, alpha, locked, engine, dimension);
        public static G.Vehicle CreateVehicle(G.VehicleHash model, G.Vector3 pos, G.Vector3 rot, int color1, int color2, string numberPlate = "", byte alpha = 255, bool locked = false, bool engine = true, uint dimension = 0) => CreateVehicle((uint)model, pos, rot, color1, color2, numberPlate, alpha, locked, engine, dimension);
        public static G.Vehicle CreateVehicle(uint model, G.Vector3 pos, G.Vector3 rot, int color1, int color2, string numberPlate = "", byte alpha = 255, bool locked = false, bool engine = true, uint dimension = 0)
        {
            var native = M.World.Vehicles.Create(new Mint.Server.Vehicles.VehicleCreationOptions { Dimension = Dimension(dimension), LockState = locked ? Mint.Server.Vehicles.VehicleLockState.Locked : Mint.Server.Vehicles.VehicleLockState.Unlocked }, model, Position(pos), Rotation(rot));
            var vehicle = (G.Vehicle)EntityFactory.Wrap(native);
            vehicle.PrimaryColor = color1; vehicle.SecondaryColor = color2; vehicle.NumberPlate = numberPlate;
            vehicle.EngineStatus = engine; vehicle.Transparency = alpha;
            return vehicle;
        }
        public static List<G.Entity> GetVehicleOccupants(G.NetHandle vehicle) => Pools.GetAllPlayers().Where(player => player.NativePlayer.Vehicle?.Id == vehicle.Native.Id).Cast<G.Entity>().ToList();
        public static List<G.Entity> GetVehicleOccupants(G.NetHandle vehicle, int maxOccupants) => GetVehicleOccupants(vehicle).Take(maxOccupants).ToList();
        public static void SetVehicleNumberPlate(G.NetHandle vehicle, string plate) => ((G.Vehicle)EntityFactory.Wrap(vehicle.Native)).NumberPlate = plate;
        public static int GetVehicleMaxOccupants(G.VehicleHash model) => VehicleModelCatalog.GetMaxOccupants((uint)model);
        public static int GetVehicleMaxPassengers(G.VehicleHash model) => Math.Max(0, GetVehicleMaxOccupants(model) - 1);
        public static int GetVehicleClass(G.VehicleHash model) => VehicleModelCatalog.GetClass((uint)model);
    }
}
