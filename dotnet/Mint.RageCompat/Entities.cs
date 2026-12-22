using Mint.Server.Entities;
using MintServer = Mint.Server.Server;
using MVector = Mint.Server.Shared.Vector3;
using MRgba = Mint.Server.Shared.Rgba;

namespace GTANetworkAPI;

public struct NetHandle : IEquatable<NetHandle>
{
    private readonly IBaseObject native;
    public ushort Value;
    public EntityType Type;
    public NetHandle(ushort value, EntityType type) { Value = value; Type = type; native = null; }
    public NetHandle(IBaseObject native)
    {
        ArgumentNullException.ThrowIfNull(native);
        this.native = native;
        // shortcut: RAGE handles are 16-bit; widening them requires updating the gamemode's ID contracts.
        Value = checked((ushort)native.Id);
        Type = GTANetworkAPI.Entity.GetEntityType(native);
    }
    internal IBaseObject TryResolve() => native ?? (IsNull ? null : EntityFactory.Resolve(Type, Value));
    public IBaseObject Native => TryResolve()
        ?? throw new InvalidOperationException($"Entity {Type}:{Value} no longer exists");
    public bool IsNull => native == null && Value == 0;
    public T Entity<T>() where T : Entity => EntityFactory.Wrap<T>(Native);
    public bool Equals(NetHandle other) => Value == other.Value && Type == other.Type;
    public override bool Equals(object other) => other is NetHandle handle && Equals(handle);
    public override int GetHashCode() => HashCode.Combine(Value, Type);
    public override string ToString() => $"{Type}:{Value}";
    public static bool operator ==(NetHandle left, NetHandle right) => left.Equals(right);
    public static bool operator !=(NetHandle left, NetHandle right) => !left.Equals(right);
}

public abstract class Entity
{
    protected Entity(NetHandle handle) => Native = handle.Native;
    public IBaseObject Native { get; }
    public NetHandle Handle => new(Native);
    public NetHandle HandleCopy => Handle;
    public int Value => checked((int)Native.Id);
    public ushort Id => checked((ushort)Native.Id);
    public int HashCode => GetHashCode();
    public bool Exists => Native.Valid;
    public bool IsInstanceAlive => Exists;
    public bool IsNull => false;
    public EntityType Type => GetEntityType(Native);
    protected IWorldObject World => Native as IWorldObject ?? throw Unsupported("world position");
    protected IEntity GameEntity => Native as IEntity ?? throw Unsupported("entity state");
    private Mint.Server.Events.PlayerDisconnectSnapshot Snapshot => (this as Player)?.DisconnectSnapshot;
    public virtual Vector3 Position { get => FromMint(Snapshot?.Position ?? World.Position); set => World.Position = ToMint(value); }
    public Vector3 Rotation
    {
        get => FromMint(Snapshot?.Rotation ?? GetRotation(), Native is IEntity ? 180 / Math.PI : 1);
        set => SetRotation(ToMint(value, Native is IEntity ? Math.PI / 180 : 1));
    }
    private MVector GetRotation() => Native switch
    {
        IEntity entity => entity.Rotation,
        Mint.Server.World.Markers.IMarker marker => marker.Rotation,
        Mint.Server.World.TextLabels.ITextLabel label => label.Rotation,
        Mint.Server.World.Pickups.IPickup pickup => pickup.Rotation,
        Mint.Server.World.Blips.IBlip blip => new(0, 0, blip.Heading),
        _ => throw Unsupported("rotation")
    };
    private void SetRotation(MVector value)
    {
        switch (Native)
        {
            case IEntity entity: entity.Rotation = value; break;
            case Mint.Server.World.Markers.IMarker marker: marker.Rotation = value; break;
            case Mint.Server.World.TextLabels.ITextLabel label: label.Rotation = value; break;
            case Mint.Server.World.Pickups.IPickup pickup: pickup.Rotation = value; break;
            case Mint.Server.World.Blips.IBlip blip when value.X == 0 && value.Y == 0: blip.Heading = value.Z; break;
            default: throw Unsupported("rotation");
        }
    }
    public virtual float Heading => Rotation.Z;
    public uint Dimension
    {
        get
        {
            var dimension = Snapshot?.Dimension ?? World.Dimension;
            return dimension == int.MinValue ? NAPI.GlobalDimension : checked((uint)dimension);
        }
        set => World.Dimension = NAPI.Dimension(value);
    }
    public uint Model => Snapshot?.Model ?? Native switch
    {
        IEntity entity => entity.Model,
        Mint.Server.World.Pickups.IPickup pickup => pickup.CustomModel,
        _ => throw Unsupported("model")
    };
    public virtual int Transparency
    {
        get => Native switch
        {
            Mint.Server.World.Objects.IObject obj => obj.Alpha,
            Mint.Server.World.Blips.IBlip blip => blip.Alpha,
            Mint.Server.World.Markers.IMarker marker => marker.Color.A,
            Mint.Server.World.TextLabels.ITextLabel label => label.Color.A,
            Mint.Server.World.Checkpoints.ICheckpoint checkpoint => checkpoint.Color.A,
            IEntity => Native.SyncedMetadata.TryGet<int>("mint:ragemp:platform:alpha", out var alpha) ? alpha : 255,
            _ => throw Unsupported("Transparency")
        };
        set
        {
            var alpha = checked((byte)value);
            if (Native is Mint.Server.World.Objects.IObject obj) obj.Alpha = alpha;
            else if (Native is Mint.Server.World.Blips.IBlip blip) blip.Alpha = alpha;
            else if (Native is Mint.Server.World.Markers.IMarker marker) marker.Color = marker.Color.WithAlpha(alpha);
            else if (Native is Mint.Server.World.TextLabels.ITextLabel label) label.Color = label.Color.WithAlpha(alpha);
            else if (Native is Mint.Server.World.Checkpoints.ICheckpoint checkpoint) checkpoint.Color = checkpoint.Color.WithAlpha(alpha);
            else if (Native is IEntity)
            {
                Native.SyncedMetadata.Set("mint:ragemp:platform:alpha", alpha);
                MintServer.Events.EmitAllClients("mint:ragemp:platform:entityAlpha", Native, alpha);
            }
            else throw Unsupported("Transparency");
        }
    }
    public T GetData<T>(string key) => Native.GetData<T>(key, out var value) ? value : default;
    public void SetData<T>(string key, T value) => Native.SetData(key, value);
    public bool HasData(string key) => Native.HasData(key);
    public bool ResetData(string key) => Native.DeleteData(key);
    public void ResetData() => Native.ClearData();
    public IEnumerable<string> GetAllData() => Native.GetAllDataKeys();
    public void SetSharedData(string key, object value) => Native.SyncedMetadata.Set(key, EntityFactory.ToNative(value));
    public void SetSharedData(Dictionary<string, object> values) { foreach (var item in values) SetSharedData(item.Key, item.Value); }
    public T GetSharedData<T>(string key) => Native.SyncedMetadata.TryGet(key, out object value)
        ? (T)ConvertShared(value, typeof(T)) : default;
    private static object ConvertShared(object value, Type type)
    {
        var converted = EntityFactory.FromNative(value);
        if (converted == null || type.IsInstanceOfType(converted)) return converted;
        return Convert.ChangeType(converted, type, System.Globalization.CultureInfo.InvariantCulture);
    }
    public bool HasSharedData(string key) => Native.SyncedMetadata.Has(key);
    public void ResetSharedData(string key) => Native.SyncedMetadata.Delete(key);
    public void Delete()
    {
        switch (Native)
        {
            case Mint.Server.Vehicles.IVehicle vehicle: vehicle.Destroy(); break;
            case Mint.Server.World.Objects.IObject obj: obj.Destroy(); break;
            case Mint.Server.World.Peds.IPed ped: ped.Destroy(); break;
            case Mint.Server.World.ColShapes.IColShape shape: shape.Destroy(); break;
            case Mint.Server.World.Blips.IBlip blip: blip.Destroy(); break;
            case Mint.Server.World.Markers.IMarker marker: marker.Destroy(); break;
            case Mint.Server.World.TextLabels.ITextLabel label: label.Destroy(); break;
            case Mint.Server.World.Pickups.IPickup pickup: pickup.Destroy(); break;
            case Mint.Server.World.VirtualEntities.IVirtualEntity dummy: dummy.Destroy(); break;
            default: throw Unsupported("Delete");
        }
        EntityFactory.Forget(Native);
    }
    public static implicit operator NetHandle(Entity entity) => entity == null ? default : entity.Handle;
    public override bool Equals(object other) => other is Entity entity && ReferenceEquals(Native, entity.Native);
    public override int GetHashCode() => Native.GetHashCode();
    public static bool operator ==(Entity left, Entity right) => ReferenceEquals(left, right)
        || left is not null && right is not null && left.Equals(right);
    public static bool operator !=(Entity left, Entity right) => !(left == right);

    public static MVector ToMint(Vector3 value, double scale = 1) => new(value.X * scale, value.Y * scale, value.Z * scale);
    public static Vector3 FromMint(MVector value, double scale = 1) => new(value.X * scale, value.Y * scale, value.Z * scale);
    public static MRgba ToMint(Color value) => new(checked((byte)value.Red), checked((byte)value.Green), checked((byte)value.Blue), checked((byte)value.Alpha));
    public static Color FromMint(MRgba value) => new(value.R, value.G, value.B, value.A);
    protected static NotSupportedException Unsupported(string member) => new($"RAGE API {member} has no supported MiNT mapping");
    internal static EntityType GetEntityType(IBaseObject value) => value switch
    {
        Mint.Server.Players.IPlayer => EntityType.Player,
        Mint.Server.Vehicles.IVehicle => EntityType.Vehicle,
        Mint.Server.World.Checkpoints.ICheckpoint => EntityType.Checkpoint,
        Mint.Server.World.ColShapes.IColShape => EntityType.Colshape,
        Mint.Server.World.Objects.IObject => EntityType.Object,
        Mint.Server.World.Peds.IPed => EntityType.Ped,
        Mint.Server.World.Blips.IBlip => EntityType.Blip,
        Mint.Server.World.Markers.IMarker => EntityType.Marker,
        Mint.Server.World.TextLabels.ITextLabel => EntityType.TextLabel,
        Mint.Server.World.Pickups.IPickup => EntityType.Pickup,
        Mint.Server.World.VirtualEntities.IVirtualEntity => EntityType.DummyEntity,
        _ => throw Unsupported(value.Type.ToString())
    };
}
