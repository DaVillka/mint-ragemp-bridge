using Mint.Server.Entities;
using MintServer = Mint.Server.Server;
using System.Collections;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace GTANetworkAPI
{
    public static class EntityFactory
    {
        private static readonly Dictionary<IBaseObject, Entity> instances = new(ReferenceEqualityComparer.Instance);

        public static Entity Wrap(IBaseObject native)
        {
            if (native == null) return null;
            if (instances.TryGetValue(native, out var existing)) return existing;
            var handle = new NetHandle(native);
            Entity result = native switch
            {
                Mint.Server.Players.IPlayer => RAGE.Entities.Players.CreateEntity(handle),
                Mint.Server.Vehicles.IVehicle => RAGE.Entities.Vehicles.CreateEntity(handle),
                Mint.Server.World.Checkpoints.ICheckpoint => RAGE.Entities.Checkpoints.CreateEntity(handle),
                Mint.Server.World.ColShapes.IColShape => RAGE.Entities.Colshapes.CreateEntity(handle),
                Mint.Server.World.Blips.IBlip => RAGE.Entities.Blips.CreateEntity(handle),
                Mint.Server.World.Markers.IMarker => RAGE.Entities.Markers.CreateEntity(handle),
                Mint.Server.World.TextLabels.ITextLabel => RAGE.Entities.TextLabels.CreateEntity(handle),
                Mint.Server.World.Pickups.IPickup => RAGE.Entities.Pickups.CreateEntity(handle),
                Mint.Server.World.Objects.IObject => RAGE.Entities.Objects.CreateEntity(handle),
                Mint.Server.World.Peds.IPed => RAGE.Entities.Peds.CreateEntity(handle),
                Mint.Server.World.VirtualEntities.IVirtualEntity => RAGE.Entities.DummyEntities.CreateEntity(handle),
                _ => throw new NotSupportedException($"RAGE entity wrapper for MiNT {native.Type} is unavailable")
            };
            if (result == null || !ReferenceEquals(result.Native, native))
                throw new InvalidOperationException("Entity factory must return a wrapper for its supplied handle");
            instances.Add(native, result);
            return result;
        }

        public static T Wrap<T>(IBaseObject native) where T : Entity => (T)Wrap(native);
        public static void Forget(IBaseObject native)
        {
            if (instances.Remove(native, out var entity) && entity is Player player) VoiceRoutes.Default.Disconnect(player);
        }
        public static void Clear() { VoiceRoutes.Default.Clear(); instances.Clear(); }
        public static Entity[] All => instances.Values.Where(entity => entity.Exists).ToArray();

        internal static IBaseObject Resolve(EntityType type, ushort id) => type switch
        {
            EntityType.Player => MintServer.World.Players.GetById(id),
            EntityType.Vehicle => MintServer.World.Vehicles.GetById(id),
            EntityType.Object => MintServer.World.Objects.GetById(id),
            EntityType.Ped => MintServer.World.Peds.GetById(id),
            EntityType.Pickup => MintServer.World.Pickups.GetById(id),
            EntityType.Blip => MintServer.World.Blips.GetById(id),
            EntityType.Marker => MintServer.World.Markers.GetById(id),
            EntityType.Checkpoint => MintServer.World.Checkpoints.GetById(id),
            EntityType.Colshape => MintServer.World.ColShapes.GetById(id),
            EntityType.TextLabel => MintServer.World.TextLabels.GetById(id),
            EntityType.DummyEntity => MintServer.World.VirtualEntities.GetById(id),
            _ => throw new NotSupportedException($"RAGE entity lookup for {type} is unavailable")
        };

        public static object ToNative(object value)
        {
            HashSet<object> active = null;
            var nodes = 0;
            return Convert(value, 0);

            object Convert(object item, int depth)
            {
                if (++nodes > 4096 || depth > 16) throw new ArgumentException("Bridge value exceeds MiNT nesting/node limits");
                switch (item)
                {
                    case Entity entity: return entity.Native;
                    case NetHandle handle: return handle.Native;
                    case Vector3 vector: return new Mint.Server.Shared.Vector3(vector.X, vector.Y, vector.Z);
                    case Color color: return Entity.ToMint(color);
                    case byte[] binary: return binary;
                    case IDictionary dictionary:
                        return Container(dictionary, () =>
                        {
                            var sourceEntries = new List<DictionaryEntry>();
                            foreach (DictionaryEntry entry in dictionary) sourceEntries.Add(entry);
                            var entries = sourceEntries.ToArray();
                            var keys = JsonDictionaryKeys(dictionary, entries);
                            var result = new Dictionary<string, object>(StringComparer.Ordinal);
                            for (var i = 0; i < entries.Length; i++)
                                if (!result.TryAdd(keys[i], Convert(entries[i].Value, depth + 1)))
                                    throw new ArgumentException("Dictionary keys collide after JSON property-name conversion");
                            return result;
                        });
                    case IList list:
                        return Container(list, () => list.Cast<object>().Select(child => Convert(child, depth + 1)).ToArray());
                    default: return item;
                }
            }

            object Container(object item, Func<object> convert)
            {
                active ??= new HashSet<object>(ReferenceEqualityComparer.Instance);
                if (!active.Add(item)) throw new ArgumentException("Bridge value contains a cycle");
                try { return convert(); }
                finally { active.Remove(item); }
            }
        }

        private static string[] JsonDictionaryKeys(IDictionary dictionary, DictionaryEntry[] entries)
        {
            if (entries.All(entry => entry.Key is string)) return entries.Select(entry => (string)entry.Key).ToArray();
            // Serialize only keys: JSON.NET supplies invariant numeric and enum/EnumMember names,
            // while values (including native entity references) retain their transport identity.
            var serializer = JsonSerializer.CreateDefault();
            var contract = serializer.ContractResolver.ResolveContract(dictionary.GetType()) as JsonDictionaryContract;
            var keyType = contract?.DictionaryKeyType ?? typeof(object);
            var keysOnly = (IDictionary)Activator.CreateInstance(typeof(Dictionary<,>).MakeGenericType(keyType, typeof(byte)));
            foreach (var entry in entries) keysOnly.Add(entry.Key, (byte)0);
            var keys = JObject.FromObject(keysOnly, serializer).Properties().Select(property => property.Name).ToArray();
            if (keys.Length != entries.Length)
                throw new ArgumentException("Dictionary keys collide after JSON property-name conversion");
            return keys;
        }

        public static object FromNative(object value) => value switch
        {
            IBaseObject native => Wrap(native),
            Mint.Server.Shared.Vector3 vector => Entity.FromMint(vector),
            object[] values => values.Select(FromNative).ToArray(),
            _ => value
        };
    }
}

namespace RAGE
{
    public sealed class EntityPool<T> where T : GTANetworkAPI.Entity
    {
        private readonly Func<GTANetworkAPI.NetHandle, T> _default;
        private readonly Func<IEnumerable<IBaseObject>> snapshot;
        public EntityPool(Func<GTANetworkAPI.NetHandle, T> factory)
        {
            CreateEntity = _default = factory;
        }
        internal EntityPool(Func<GTANetworkAPI.NetHandle, T> factory, Func<IEnumerable<IBaseObject>> snapshot) : this(factory) =>
            this.snapshot = snapshot;
        public T[] All => snapshot == null
            ? GTANetworkAPI.EntityFactory.All.OfType<T>().ToArray()
            : snapshot().Select(GTANetworkAPI.EntityFactory.Wrap<T>).ToArray();
        public Func<GTANetworkAPI.NetHandle, T> CreateEntity { get; set; }
        internal void Reset() => CreateEntity = _default;
    }

    public static class Entities
    {
        internal static void ResetFactories()
        {
            Players.Reset();
            Vehicles.Reset();
            Peds.Reset();
            Objects.Reset();
            Colshapes.Reset();
            Blips.Reset();
            Markers.Reset();
            Checkpoints.Reset();
            DummyEntities.Reset();
            Pickups.Reset();
            TextLabels.Reset();
        }

        public static EntityPool<GTANetworkAPI.Player> Players { get; } = new(handle => new(handle), () => MintServer.World.Players.All);
        public static EntityPool<GTANetworkAPI.Vehicle> Vehicles { get; } = new(handle => new(handle), () => MintServer.World.Vehicles.All);
        public static EntityPool<GTANetworkAPI.Ped> Peds { get; } = new(handle => new(handle), () => MintServer.World.Peds.All);
        public static EntityPool<GTANetworkAPI.Object> Objects { get; } = new(handle => new(handle), () => MintServer.World.Objects.All);
        public static EntityPool<GTANetworkAPI.ColShape> Colshapes { get; } = new(handle => new(handle), () => MintServer.World.ColShapes.All);
        public static EntityPool<GTANetworkAPI.Blip> Blips { get; } = new(handle => new(handle), () => MintServer.World.Blips.All);
        public static EntityPool<GTANetworkAPI.Marker> Markers { get; } = new(handle => new(handle), () => MintServer.World.Markers.All);
        public static EntityPool<GTANetworkAPI.Checkpoint> Checkpoints { get; } = new(handle => new(handle), () => MintServer.World.Checkpoints.All);
        public static EntityPool<GTANetworkAPI.DummyEntity> DummyEntities { get; } = new(handle => new(handle), () => MintServer.World.VirtualEntities.All);
        public static EntityPool<GTANetworkAPI.Pickup> Pickups { get; } = new(handle => new(handle), () => MintServer.World.Pickups.All);
        public static EntityPool<GTANetworkAPI.TextLabel> TextLabels { get; } = new(handle => new(handle), () => MintServer.World.TextLabels.All);
    }
}
