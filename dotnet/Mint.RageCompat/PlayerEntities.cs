using System.Globalization;
using System.Text;
using Mint.Server.Players;

namespace GTANetworkAPI;

public class Player(NetHandle handle) : Entity(handle)
{
    private static readonly UTF8Encoding utf8 = new(false, true);
    private sealed record PlayerIdentity(string Name, string Serial, string SocialClubName, ulong? SocialClubId, string Address);
    private PlayerIdentity identity;
    private string logicalName;
    private PlayerIdentity Identity { get { CaptureIdentity(); return identity; } }
    public IPlayer NativePlayer => (IPlayer)Native;
    public Mint.Server.Events.PlayerDisconnectSnapshot DisconnectSnapshot { get; internal set; }
    public Vehicle Vehicle => DisconnectSnapshot == null ? EntityFactory.Wrap<Vehicle>(NativePlayer.Vehicle) : null;
    public bool IsInVehicle => DisconnectSnapshot is { } snapshot ? snapshot.VehicleId.HasValue : NativePlayer.IsInVehicle;
    public int VehicleSeat => (DisconnectSnapshot is { } snapshot ? snapshot.Seat ?? 0 : NativePlayer.Seat) - 1;
    public int Ping => checked((int)NativePlayer.Ping);
    public string Name
    {
        get => logicalName ?? identity?.Name ?? DisconnectSnapshot?.Name ?? NativePlayer.Name;
        set
        {
            if (string.IsNullOrWhiteSpace(value) || value.Trim() != value || utf8.GetByteCount(value) > 128 || value.Any(char.IsControl))
                throw new ArgumentException("Player name must contain 1..128 UTF-8 bytes without controls or surrounding spaces", nameof(value));
            Native.SyncedMetadata.Set("mint:ragemp:playerName", value);
            logicalName = value;
        }
    }
    public void CaptureIdentity()
    {
        if (identity != null) return;
        var player = NativePlayer;
        var hasId = ulong.TryParse(player.SocialId, NumberStyles.None, CultureInfo.InvariantCulture, out var socialId) && socialId != 0;
        identity = new(player.Name, player.HwidHash, player.SocialClubName, hasId ? socialId : null, player.Ip);
    }
    public string Serial => Identity.Serial;
    public string SocialClubName => Identity.SocialClubName;
    public ulong SocialClubId => Identity.SocialClubId
        ?? throw new InvalidOperationException("MiNT did not supply a numeric Rockstar Social ID for this connection.");
    public string Address => Identity.Address;
    public int Health { get => DisconnectSnapshot?.Health ?? NativePlayer.Health; set => NativePlayer.Health = HealthToMint(value); }
    public int Armor { get => DisconnectSnapshot?.Armor ?? NativePlayer.Armor; set => NativePlayer.Armor = checked((ushort)value); }
    public bool IsAiming => NativePlayer.IsAiming;
    public bool IsShooting => NativePlayer.IsShooting;
    public bool IsReloading => NativePlayer.IsReloading;
    public bool IsInCover => NativePlayer.IsInCover;
    public bool IsOnLadder => NativePlayer.IsOnLadder;
    public bool Dead => DisconnectSnapshot?.IsDead ?? NativePlayer.IsDead;
    public Vector3 AimingPoint => FromMint(NativePlayer.AimPosition);
    public WeaponHash CurrentWeapon => (WeaponHash)(DisconnectSnapshot?.CurrentWeapon ?? NativePlayer.Weapons.CurrentWeapon);
    public WeaponHash[] Weapons => NativePlayer.Weapons.GetWeapons().Select(weapon => (WeaponHash)weapon.Hash).ToArray();
    public new float Heading { get => base.Heading; set { var rotation = Rotation; rotation.Z = value; Rotation = rotation; } }
    public Vector3 Velocity
    {
        get => DisconnectSnapshot is { } snapshot ? FromMint(snapshot.Velocity) : throw Unsupported("Player.Velocity getter");
        set => NativePlayer.Remote.Emit("mint:ragemp:platform:velocity", ToMint(value));
    }
    public HeadBlend HeadBlend
    {
        get
        {
            var value = NativePlayer.Appearance.HeadBlendData;
            return new() { ShapeFirst = checked((byte)value.ShapeFirstID), ShapeSecond = checked((byte)value.ShapeSecondID),
                ShapeThird = checked((byte)value.ShapeThirdID), SkinFirst = checked((byte)value.SkinFirstID),
                SkinSecond = checked((byte)value.SkinSecondID), SkinThird = checked((byte)value.SkinThirdID),
                ShapeMix = value.ShapeMix, SkinMix = value.SkinMix, ThirdMix = value.ThirdMix };
        }
        set => NativePlayer.Appearance.SetHeadBlendData(value.ShapeFirst, value.ShapeSecond, value.ShapeThird,
            value.SkinFirst, value.SkinSecond, value.SkinThird, value.ShapeMix, value.SkinMix, value.ThirdMix);
    }
    public void SetOwnSharedData(string key, object value) => NativePlayer.LocalMetadata.Set(key, EntityFactory.ToNative(value));
    public void SetOwnSharedData(Dictionary<string, object> values) { foreach (var pair in values) SetOwnSharedData(pair.Key, pair.Value); }
    public T GetOwnSharedData<T>(string key) => NativePlayer.LocalMetadata.TryGet<T>(key, out var value) ? value : default;
    public bool HasOwnSharedData(string key) => NativePlayer.LocalMetadata.Has(key);
    public void ResetOwnSharedData(string key) => NativePlayer.LocalMetadata.Delete(key);
    public void SendChatMessage(string message) => NAPI.Chat.SendChatMessageToPlayer(this, message);
    public void SendChatMessage(string sender, string message) => SendChatMessage($"{sender}: {message}");
    public void SendNotification(string message, bool flashing = false) =>
        TriggerEvent("mint:ragemp:platform:notification", message, flashing);
    public void SendPictureNotificationToPlayer(string body, string pic, int flash, int iconType, string sender, string subject) =>
        TriggerEvent("mint:ragemp:platform:pictureNotification", pic, sender, subject, body, flash != 0, iconType);
    public void Ban() => Ban(string.Empty);
    public void Ban(string reason)
    {
        var ban = NAPI.Server.BanPlayer ?? throw new NotSupportedException("Configure NAPI.Server.BanPlayer in your resource to persist bans and disconnect players.");
        ban(this, reason);
    }
    public bool OutgoingSyncDisabled
    {
        get => false;
        set { if (value) throw Unsupported("Player.OutgoingSyncDisabled requires server-side visibility control"); }
    }
    public void SetIntoVehicle(NetHandle vehicle, int seat)
    {
        if (seat is < 0 or > 15) throw new ArgumentOutOfRangeException(nameof(seat));
        NativePlayer.SetIntoVehicle((Mint.Server.Vehicles.IVehicle)vehicle.Native, seat + 1);
    }
    public void WarpOutOfVehicle() => NativePlayer.RemoveFromVehicle();
    public void SetSkin(PedHash model) => SetSkin((uint)model);
    public void SetSkin(uint model) => NativePlayer.Model = model;
    public void Spawn(Vector3 position) => NativePlayer.Spawn(ToMint(position));
    public void PlayAnimation(string dictionary, string name, int flags) =>
        NativePlayer.Actions.PlayAnimation(dictionary, name, 8, -8, -1, flags, 0, false, 0, false);
    public void PlayScenario(string name) => NativePlayer.Actions.PlayScenario(name);
    public void StopAnimation() => NativePlayer.Actions.ClearTasks();
    public void EnableVoiceTo(Player target) => EnableVoiceTo(target, 0);
    public void DisableVoiceTo(Player target) => DisableVoiceTo(target, 0);
    public void EnableVoiceTo(Player target, double maxDistance, string channel = "") =>
        VoiceRoutes.Default.Enable(this, target, maxDistance, channel);
    public void DisableVoiceTo(Player target, double maxDistance, string channel = "") =>
        VoiceRoutes.Default.Disable(this, target, maxDistance, channel);
    public void ClearDecorations() => NativePlayer.Appearance.ClearDecorations();
    public void SetDecoration(Decoration decoration) => NativePlayer.Appearance.AddDecoration(decoration.Collection, decoration.Overlay);
    public void SetDecoration(Decoration[] decorations) { foreach (var decoration in decorations) SetDecoration(decoration); }
    public void RemoveDecoration(Decoration decoration) => NativePlayer.Appearance.RemoveDecoration(decoration.Collection, decoration.Overlay);
    public void UpdateHeadBlend(float shapeMix, float skinMix, float thirdMix)
    {
        var blend = HeadBlend;
        blend.ShapeMix = shapeMix; blend.SkinMix = skinMix; blend.ThirdMix = thirdMix;
        HeadBlend = blend;
    }
    public void SetCustomization(bool male, HeadBlend blend, byte eyeColor, byte hairColor, byte hairHighlight,
        float[] faceFeatures, Dictionary<int, HeadOverlay> overlays, Decoration[] decorations)
    {
        SetSkin(male ? 0x705E61F2u : 0x9C9EFFD8u);
        HeadBlend = blend;
        NativePlayer.Appearance.SetEyeColor(eyeColor);
        NativePlayer.Appearance.HairColor = hairColor;
        NativePlayer.Appearance.HairHighlightColor = hairHighlight;
        for (var index = 0; index < faceFeatures.Length; index++) SetFaceFeature(index, faceFeatures[index]);
        foreach (var overlay in overlays) SetHeadOverlay(overlay.Key, overlay.Value);
        ClearDecorations();
        SetDecoration(decorations);
    }
    public void SetFaceFeature(int index, float value) => RequireAppearance(NativePlayer.Appearance.SetFaceFeature(checked((byte)index), value), "SetFaceFeature");
    public float GetFaceFeature(int index) => NativePlayer.Appearance.GetFaceFeatureScale(checked((byte)index));
    public void SetHeadOverlay(int index, HeadOverlay overlay)
    {
        var id = checked((byte)index);
        RequireAppearance(NativePlayer.Appearance.SetHeadOverlay(id, overlay.Index, overlay.Opacity), "SetHeadOverlay");
        var colorType = index is 1 or 2 or 10 ? (byte)1 : (byte)2;
        RequireAppearance(NativePlayer.Appearance.SetHeadOverlayColor(id, colorType, overlay.Color, overlay.SecondaryColor), "SetHeadOverlayColor");
    }
    public HeadOverlay GetHeadOverlay(int index)
    {
        var value = NativePlayer.Appearance.GetHeadOverlay(checked((byte)index));
        return new() { Index = value.Index, Opacity = value.Opacity, Color = value.ColorIndex, SecondaryColor = value.SecondColorIndex };
    }
    public void SetHeadBlendPaletteColor(int index, Color color) => RequireAppearance(NativePlayer.Appearance.SetHeadBlendPaletteColor(checked((byte)index), ToMint(color)), "SetHeadBlendPaletteColor");
    public Color GetHeadBlendPaletteColor(int index) => FromMint(NativePlayer.Appearance.GetHeadBlendPaletteColor(checked((byte)index)));
    public void RemoveHeadBlendPaletteColor(int index) => throw Unsupported("Player.RemoveHeadBlendPaletteColor(index); MiNT only removes the complete palette");
    public void SetClothes(int component, int drawable, int texture) => SetClothes(component, drawable, texture, 0);
    public void SetClothes(int component, int drawable, int texture, int palette) =>
        RequireAppearance(NativePlayer.Appearance.SetClothes(checked((byte)component), checked((ushort)drawable), checked((byte)texture), checked((byte)palette)), "SetClothes");
    public void SetAccessories(int component, int drawable, int texture)
    {
        if (drawable < 0) ClearAccessory(component);
        else RequireAppearance(NativePlayer.Appearance.SetProps(checked((byte)component), checked((ushort)drawable), checked((byte)texture)), "SetAccessories");
    }
    public int GetClothesDrawable(int component) => NativePlayer.Appearance.GetClothes(checked((byte)component)).Drawable;
    public int GetClothesTexture(int component) => NativePlayer.Appearance.GetClothes(checked((byte)component)).Texture;
    public int GetAccessoryDrawable(int component) => NativePlayer.Appearance.GetProps(checked((byte)component)).Drawable;
    public int GetAccessoryTexture(int component) => NativePlayer.Appearance.GetProps(checked((byte)component)).Texture;
    public void ClearAccessory(int component) => NativePlayer.Appearance.ClearProps(checked((byte)component));
    public void GiveWeapon(WeaponHash weapon, int ammo) => NativePlayer.Weapons.GiveWeapon((uint)weapon, ammo, false);
    public void SetWeaponAmmo(WeaponHash weapon, int ammo) => NativePlayer.Weapons.SetWeaponAmmo((uint)weapon, checked((ushort)ammo));
    public int GetWeaponAmmo(WeaponHash weapon) => NativePlayer.Weapons.GetWeaponAmmo((uint)weapon);
    public void RemoveWeapon(WeaponHash weapon) => NativePlayer.Weapons.RemoveWeapon((uint)weapon);
    public void RemoveAllWeapons() => NativePlayer.Weapons.RemoveAllWeapons();
    public void Kick(string reason = "") => NativePlayer.Kick(reason);
    public void KickSilent(string reason = "") => NativePlayer.Kick(reason);
    public void Kill() => NativePlayer.Health = 0;
    public void TriggerEvent(string name, params object[] arguments) => NativePlayer.Remote.Emit(name, arguments.Select(EntityFactory.ToNative).ToArray());
    public async Task<object> TriggerProcedure(string name, params object[] arguments) =>
        await NativePlayer.Remote.EmitRpcAsync<object>(name, arguments.Select(EntityFactory.ToNative).ToArray());
    public void Eval(string code) => throw Unsupported("Player.Eval; replace arbitrary client code with a declared event");
    private static ushort HealthToMint(int health) => health < 0 ? throw new ArgumentOutOfRangeException(nameof(health)) : checked((ushort)health);
    private static void RequireAppearance(bool accepted, string operation)
    {
        if (!accepted) throw new InvalidOperationException($"MiNT rejected player appearance operation {operation}");
    }
}
