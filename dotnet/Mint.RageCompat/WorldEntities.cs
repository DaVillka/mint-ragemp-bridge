using Mint.Server.World.Blips;
using Mint.Server.World.Checkpoints;
using Mint.Server.World.ColShapes;
using Mint.Server.World.Markers;
using Mint.Server.World.TextLabels;
using MVector = Mint.Server.Shared.Vector3;

namespace GTANetworkAPI;

public class Object(NetHandle handle) : Entity(handle);

public class Ped(NetHandle handle) : Entity(handle)
{
    public Player Controller
    {
        get => EntityFactory.Wrap<Player>(GameEntity.NetworkOwner);
        set { if (value == null) GameEntity.ResetNetworkOwner(); else GameEntity.SetNetworkOwner(value.NativePlayer); }
    }
}

public class Blip(NetHandle handle) : Entity(handle)
{
    public IBlip NativeBlip => (IBlip)Native;
    public int Color { get => checked((int)NativeBlip.Color); set => NativeBlip.Color = checked((uint)value); }
    public string Name { get => NativeBlip.Name; set => NativeBlip.Name = value; }
    public bool ShortRange { get => NativeBlip.ShortRange; set => NativeBlip.ShortRange = value; }
    public uint Sprite { get => NativeBlip.Sprite; set => NativeBlip.Sprite = value; }
    public float Scale { get => (float)NativeBlip.Scale; set => NativeBlip.Scale = value; }
    public bool RouteVisible { get => NativeBlip.Route; set => NativeBlip.Route = value; }
    public int RouteColor { get => unchecked((int)NativeBlip.RouteColor.ToArgb()); set => NativeBlip.RouteColor = Mint.Server.Shared.Rgba.FromArgb(unchecked((uint)value)); }
}

public class ColShape(NetHandle handle) : Entity(handle)
{
    public IColShape NativeColShape => (IColShape)Native;
    private MVector CenterOffset => NativeColShape.ColShapeType == ColShapeType.Cylinder
        ? MVector.UnitZ * (NativeColShape.Height / 2) : MVector.Zero;
    public override Vector3 Position
    {
        get => FromMint(NativeColShape.Position + CenterOffset);
        set => NativeColShape.Position = ToMint(value) - CenterOffset;
    }
    public delegate void ColShapeEvent(ColShape shape, Player player);
    public event ColShapeEvent OnEntityEnterColShape;
    public event ColShapeEvent OnEntityExitColShape;
    public bool IsPointWithin(Vector3 position) => NativeColShape.IsPointIn(ToMint(position), NativeColShape.Dimension);
    public void RaiseEnter(Player player) => OnEntityEnterColShape?.Invoke(this, player);
    public void RaiseExit(Player player) => OnEntityExitColShape?.Invoke(this, player);
}

public class Marker(NetHandle handle) : Entity(handle)
{
    public IMarker NativeMarker => (IMarker)Native;
    public uint MarkerType { get => (uint)NativeMarker.MarkerType; set => NativeMarker.MarkerType = (Mint.Server.World.Markers.MarkerType)value; }
    public float Scale { get => (float)NativeMarker.Scale.X; set => NativeMarker.Scale = new(value, value, value); }
    public Vector3 Direction { get => FromMint(NativeMarker.Direction); set => NativeMarker.Direction = ToMint(value); }
    public Color Color { get => FromMint(NativeMarker.Color); set => NativeMarker.Color = ToMint(value); }
}

public class Checkpoint(NetHandle handle) : ColShape(handle)
{
    public ICheckpoint NativeCheckpoint => (ICheckpoint)Native;
    public float Scale { get => (float)NativeCheckpoint.Radius; set => NativeCheckpoint.Radius = value; }
    public Vector3 Direction { get => FromMint(NativeCheckpoint.NextPosition); set => NativeCheckpoint.NextPosition = ToMint(value); }
    public Color Color { get => FromMint(NativeCheckpoint.Color); set => NativeCheckpoint.Color = ToMint(value); }
}

public class TextLabel(NetHandle handle) : Entity(handle)
{
    public ITextLabel NativeTextLabel => (ITextLabel)Native;
    public string Text { get => NativeTextLabel.Text; set => NativeTextLabel.Text = value; }
    public Color Color { get => FromMint(NativeTextLabel.Color); set => NativeTextLabel.Color = ToMint(value); }
    // NAPI allows seeing through obstacles, whereas JS requests a line-of-sight check.
    private const string LineOfSightKey = "mint:ragemp:labelLos";
    internal static bool ReadSeethrough(Func<string, object> read) => read(LineOfSightKey) is not true;
    internal static void WriteSeethrough(Action<string, object> write, bool value) => write(LineOfSightKey, !value);
    public bool Seethrough
    {
        get => ReadSeethrough(GetSharedData<object>);
        set => WriteSeethrough(SetSharedData, value);
    }
    public float Range { get => NativeTextLabel.StreamingDistance; set => throw Unsupported("TextLabel.Range setter; recreate the label with its new streaming distance"); }
}

public class Pickup(NetHandle handle) : Entity(handle)
{
    public Mint.Server.World.Pickups.IPickup NativePickup => (Mint.Server.World.Pickups.IPickup)Native;
    public int Amount => NativePickup.Amount;
    public uint CustomModel => NativePickup.CustomModel;
    public bool PickedUp => throw Unsupported("Pickup.PickedUp");
    public void Respawn() => throw Unsupported("Pickup.Respawn; use MiNT pickup respawn configuration");
}

public class DummyEntity(NetHandle handle) : Entity(handle)
{
    public int DummyType
    {
        get => GetSharedData<int>("mint:ragemp:dummyType");
        set => SetSharedData("mint:ragemp:dummyType", value);
    }
}
