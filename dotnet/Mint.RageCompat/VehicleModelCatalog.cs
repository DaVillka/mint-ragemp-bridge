using Newtonsoft.Json.Linq;
using MintServer = Mint.Server.Server;

namespace GTANetworkAPI;

public sealed class VehicleModelDefinition
{
    public string DisplayName { get; set; }
    public int? VehicleClass { get; set; }
    public int? MaxOccupants { get; set; }
}

public static class VehicleModelCatalog
{
    private static readonly Dictionary<uint, VehicleModelDefinition> authored = [];
    private static readonly Dictionary<uint, VehicleModelDefinition> legacy = [];

    public static void Initialize()
    {
        authored.Clear();
        legacy.Clear();
    }

    public static void LoadAuthored(string path) => Load(path, authored);
    public static void LoadLegacy(string path) => Load(path, legacy);
    private static void Load(string path, Dictionary<uint, VehicleModelDefinition> target)
    {
        var json = JObject.Parse(File.ReadAllText(path), new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
        var parsed = new Dictionary<uint, VehicleModelDefinition>();
        foreach (var entry in json.Properties())
        {
            if (!uint.TryParse(entry.Name, out var hash)) throw new InvalidDataException($"Invalid vehicle hash '{entry.Name}' in {path}");
            var definition = entry.Value.ToObject<VehicleModelDefinition>() ?? throw new InvalidDataException($"Empty vehicle definition {entry.Name} in {path}");
            if (definition.VehicleClass is not (>= 0 and <= 22))
                throw new InvalidDataException($"Invalid or missing VehicleClass for vehicle {entry.Name} in {path}");
            if (definition.MaxOccupants is < 0)
                throw new InvalidDataException($"Invalid MaxOccupants for vehicle {entry.Name} in {path}");
            parsed.Add(hash, definition);
        }
        foreach (var entry in parsed) target[entry.Key] = entry.Value;
    }

    public static bool TryGetClass(uint model, out int vehicleClass)
    {
        if (authored.TryGetValue(model, out var custom)) { vehicleClass = custom.VehicleClass.Value; return true; }
        var native = MintServer.GameData.GetVehicleModelInfo(model);
        if (native != null) { vehicleClass = native.Class; return true; }
        if (legacy.TryGetValue(model, out var stored)) { vehicleClass = stored.VehicleClass.Value; return true; }
        vehicleClass = default;
        return false;
    }
    public static int GetClass(uint model) => TryGetClass(model, out var vehicleClass) ? vehicleClass
        : throw new NotSupportedException($"Vehicle class data unavailable for {model}. Supply custom data with VehicleModelCatalog.LoadAuthored(path).");
    public static string GetDisplayName(uint model)
    {
        if (authored.TryGetValue(model, out var custom) && custom.DisplayName != null) return custom.DisplayName;
        var native = MintServer.GameData.GetVehicleModelInfo(model);
        if (native?.DisplayName != null) return native.DisplayName;
        if (legacy.TryGetValue(model, out var stored) && stored.DisplayName != null) return stored.DisplayName;
        throw new NotSupportedException($"Vehicle display name unavailable for {model}");
    }
    public static int GetMaxOccupants(uint model)
    {
        if (authored.TryGetValue(model, out var custom)) return custom.MaxOccupants
            ?? throw new NotSupportedException($"Authored vehicle layout seat data unavailable for {model}");
        var native = MintServer.GameData.GetVehicleModelInfo(model);
        if (native?.Metadata != null) return native.Metadata.Seats;
        if (legacy.TryGetValue(model, out var stored) && stored.MaxOccupants.HasValue) return stored.MaxOccupants.Value;
        throw new NotSupportedException($"Vehicle seat data unavailable for {model}; provide its authored vehicle layout");
    }
}
