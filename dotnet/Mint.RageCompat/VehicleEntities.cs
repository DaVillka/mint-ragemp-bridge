using Mint.Server.Vehicles;
using System.Text;
using MintServer = Mint.Server.Server;

namespace GTANetworkAPI;

public class Vehicle(NetHandle handle) : Entity(handle)
{
    private int frontWheelMod = -1;
    private string logicalNumberPlate;
    private static readonly UTF8Encoding strictUtf8 = new(false, true);
    public IVehicle NativeVehicle => (IVehicle)Native;
    public Player Controller => EntityFactory.Wrap<Player>(NativeVehicle.NetworkOwner);
    public int PrimaryColor { get => NativeVehicle.Appearance.PrimaryColor; set => NativeVehicle.Appearance.PrimaryColor = checked((byte)value); }
    public int SecondaryColor { get => NativeVehicle.Appearance.SecondaryColor; set => NativeVehicle.Appearance.SecondaryColor = checked((byte)value); }
    public Color CustomPrimaryColor { get => FromMint(NativeVehicle.Appearance.PrimaryColorRgb); set => NativeVehicle.Appearance.PrimaryColorRgb = ToMint(value); }
    public Color CustomSecondaryColor { get => FromMint(NativeVehicle.Appearance.SecondaryColorRgb); set => NativeVehicle.Appearance.SecondaryColorRgb = ToMint(value); }
    public float Health { get => NativeVehicle.Damage.EngineHealth; set => NativeVehicle.Damage.EngineHealth = checked((int)value); }
    public int Livery { get => NativeVehicle.Appearance.Livery == byte.MaxValue ? -1 : NativeVehicle.Appearance.Livery; set => NativeVehicle.Appearance.Livery = ModIndex(value); }
    public Vehicle Trailer => EntityFactory.Wrap<Vehicle>(NativeVehicle.Attachments.Attached);
    public Vehicle TraileredBy => EntityFactory.Wrap<Vehicle>(NativeVehicle.Attachments.AttachedTo);
    public bool Siren => NativeVehicle.SirenActive;
    public string NumberPlate
    {
        get => logicalNumberPlate ?? NativeVehicle.Appearance.NumberplateText;
        set
        {
            ArgumentNullException.ThrowIfNull(value);
            if (value.Contains('\0')) throw new ArgumentException("Number plates cannot contain NUL", nameof(value));
            var bytes = strictUtf8.GetByteCount(value);
            var characters = 0;
            var displayedBytes = 0;
            foreach (var rune in value.EnumerateRunes())
            {
                if (displayedBytes + rune.Utf8SequenceLength > 8) break;
                displayedBytes += rune.Utf8SequenceLength;
                characters += rune.Utf16SequenceLength;
            }
            // shortcut: MiNT renders at most 8 UTF-8 bytes; keep the complete logical plate until that wire limit changes.
            NativeVehicle.Appearance.NumberplateText = value[..characters];
            logicalNumberPlate = value;
            if (displayedBytes < bytes)
                System.Diagnostics.Trace.WriteLine($"[MiNT RAGE bridge] Vehicle {Value}: plate display uses {displayedBytes} of {bytes} UTF-8 bytes; logical plate retained.");
        }
    }
    public bool CustomTires { get => NativeVehicle.Wheels.CustomTires; set => NativeVehicle.Wheels.CustomTires = value; }
    public int NumberPlateStyle { get => (int)NativeVehicle.Appearance.NumberPlateStyle; set => NativeVehicle.Appearance.NumberPlateStyle = (Mint.Server.Vehicles.Appearance.NumberPlateStyle)value; }
    public int PearlescentColor { get => NativeVehicle.Appearance.PearlColor; set => NativeVehicle.Appearance.PearlColor = checked((byte)value); }
    public int WheelColor { get => NativeVehicle.Wheels.WheelColor; set => NativeVehicle.Wheels.WheelColor = checked((byte)value); }
    public int WheelType { get => NativeVehicle.Wheels.WheelType; set => SetMod(52, value); }
    public bool EngineStatus { get => NativeVehicle.EngineOn; set => NativeVehicle.EngineOn = value; }
    public Color TyreSmokeColor { get => FromMint(NativeVehicle.Wheels.TireSmokeColor); set => NativeVehicle.Wheels.TireSmokeColor = ToMint(value); }
    public int WindowTint
    {
        get => (int)NativeVehicle.Appearance.WindowTint;
        set
        {
            // Legacy byte 255 is the -1 no-tint sentinel, present on the Sovereign row in the supplied database.
            var tint = value is -1 or 255 ? 0 : value;
            if (tint is < 0 or > 6) throw new ArgumentOutOfRangeException(nameof(value));
            NativeVehicle.Appearance.WindowTint = (Mint.Server.Vehicles.Appearance.WindowTint)tint;
        }
    }
    public Color NeonColor { get => FromMint(NativeVehicle.Appearance.NeonColor); set => NativeVehicle.Appearance.NeonColor = ToMint(value); }
    public int DashboardColor { get => NativeVehicle.Appearance.DashboardColor; set => NativeVehicle.Appearance.DashboardColor = checked((byte)value); }
    public int TrimColor { get => NativeVehicle.Appearance.InteriorColor; set => NativeVehicle.Appearance.InteriorColor = checked((byte)value); }
    public bool Neons { get => NativeVehicle.Appearance.IsNeonActive; set => NativeVehicle.Appearance.SetNeonActive(value, value, value, value); }
    public bool Locked
    {
        get => NativeVehicle.LockState is not VehicleLockState.None and not VehicleLockState.Unlocked;
        set => NativeVehicle.LockState = value ? VehicleLockState.Locked : VehicleLockState.Unlocked;
    }
    public string DisplayName => VehicleModelCatalog.GetDisplayName(Model);
    public int Class => VehicleModelCatalog.GetClass(Model);
    public int ClassName => Class;
    public int MaxOccupants => VehicleModelCatalog.GetMaxOccupants(Model);
    public int MaxPassengers => MaxOccupants - 1;
    public List<Entity> Occupants => MintServer.World.Players.All.Where(player => player.Vehicle?.Key == Native.Key).Select(EntityFactory.Wrap).ToList();
    public Vector3 Velocity => FromMint(NativeVehicle.Velocity);
    public void Repair() => NativeVehicle.Damage.Repair();
    public void Spawn(Vector3 position, float heading) { Position = position; NativeVehicle.Heading = heading; }
    public void SetExtra(int extra, bool enabled) => NativeVehicle.Appearance.ToggleExtra(checked((byte)extra), enabled);
    public bool GetExtra(int extra) => NativeVehicle.Appearance.IsExtraOn(checked((byte)extra));
    public void SetMod(int category, int index)
    {
        ValidateModCategory(category);
        if (index < -1) throw new ArgumentOutOfRangeException(nameof(index));
        switch (category)
        {
            case 48:
                _ = ModIndex(index);
                Native.SyncedMetadata.Set("mint:ragemp:platform:liveryMod", index);
                MintServer.Events.EmitAllClients("mint:ragemp:platform:vehicleMod", Native, category, index);
                return;
            case 50: Livery = index; return;
            case 51:
                if (index == -1) throw Unsupported("RemoveMod(WheelsColor); restore an authored palette color explicitly");
                WheelColor = index; return;
            case 52:
                // MiNT writes both values together. Slot 23 cannot be read before its first write.
                var front = index == -1 ? -1 : frontWheelMod;
                NativeVehicle.Wheels.SetWheels(index == -1 ? (byte)0 : checked((byte)index), ModIndex(front));
                frontWheelMod = front;
                return;
            case 53: NumberPlateStyle = index == -1 ? 0 : index; return;
            case 54:
                if (index == -1) throw Unsupported("RemoveMod(PearlColor); restore an authored palette color explicitly");
                PearlescentColor = index; return;
            case 55: WindowTint = index == -1 ? 0 : index; return;
        }
        if (!NativeVehicle.Appearance.SetMod(checked((byte)category), ModIndex(index)))
            throw new InvalidOperationException($"MiNT rejected vehicle mod {category}:{index}");
        if (category == 23) frontWheelMod = index;
    }
    public int GetMod(int category)
    {
        ValidateModCategory(category);
        switch (category)
        {
            case 48: return Native.SyncedMetadata.TryGet<int>("mint:ragemp:platform:liveryMod", out var livery) ? livery : -1;
            case 50: return Livery;
            case 51: return WheelColor;
            case 52: return WheelType;
            case 53: return NumberPlateStyle;
            case 54: return PearlescentColor;
            case 55: return WindowTint;
        }
        var value = NativeVehicle.Appearance.GetMod(checked((byte)category));
        return value == byte.MaxValue ? -1 : value;
    }
    public void RemoveMod(int category) => SetMod(category, -1);
    private static void ValidateModCategory(int category)
    {
        if (category is < 0 or > 55 or 49) throw new ArgumentOutOfRangeException(nameof(category));
    }
    private static byte ModIndex(int index) => index is < -1 or > 254
        ? throw new ArgumentOutOfRangeException(nameof(index)) : index == -1 ? byte.MaxValue : (byte)index;
}
