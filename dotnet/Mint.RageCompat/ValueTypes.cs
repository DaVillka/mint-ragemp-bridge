#nullable enable
using System;
using Newtonsoft.Json;
using System.Text.Json.Serialization;
using MintVector3 = Mint.Server.Shared.Vector3;

namespace GTANetworkAPI;

public class Vector3 : IEquatable<Vector3>
{
    [JsonProperty("x"), JsonPropertyName("x")]
    public float X { get; set; }
    [JsonProperty("y"), JsonPropertyName("y")]
    public float Y { get; set; }
    [JsonProperty("z"), JsonPropertyName("z")]
    public float Z { get; set; }
    [Newtonsoft.Json.JsonIgnore, System.Text.Json.Serialization.JsonIgnore]
    public Vector3 Normalized
    {
        get
        {
            var result = Copy();
            result.Normalize();
            return result;
        }
    }

    public Vector3() { }
    public Vector3(float x, float y, float z) => (X, Y, Z) = (x, y, z);
    public Vector3(double x, double y, double z) : this((float)x, (float)y, (float)z) { }

    public float LengthSquared() => X * X + Y * Y + Z * Z;
    public float Length() => MathF.Sqrt(LengthSquared());
    public void Normalize()
    {
        var length = Length();
        if (length == 0) return;
        X /= length;
        Y /= length;
        Z /= length;
    }

    public Vector3 Copy() => new(X, Y, Z);
    public Vector3 Add(Vector3 other) => this + other;
    public Vector3 Subtract(Vector3 other) => this - other;
    public Vector3 Multiply(float amount) => this * amount;
    public Vector3 Divide(float amount) => this / amount;
    public float DistanceTo(Vector3 other) => Distance(this, other);
    public float DistanceToSquared(Vector3 other) => DistanceSquared(this, other);
    public float DistanceToSquared2D(Vector3 other) =>
        (X - other.X) * (X - other.X) + (Y - other.Y) * (Y - other.Y);
    public float DistanceTo2D(Vector3 other) => MathF.Sqrt(DistanceToSquared2D(other));
    public Vector3 Around(float distance) => this + RandomXy() * distance;
    public static Vector3 RandomXy()
    {
        var angle = Random.Shared.NextSingle() * MathF.Tau;
        return new(MathF.Cos(angle), MathF.Sin(angle), 0);
    }

    public static float Distance(Vector3 left, Vector3 right) => (left - right).Length();
    public static float DistanceSquared(Vector3 left, Vector3 right) => (left - right).LengthSquared();
    public static Vector3 Lerp(Vector3 from, Vector3 to, float amount) => from + (to - from) * amount;
    public static Vector3 operator +(Vector3 left, Vector3 right) =>
        new(left.X + right.X, left.Y + right.Y, left.Z + right.Z);
    public static Vector3 operator -(Vector3 left, Vector3 right) =>
        new(left.X - right.X, left.Y - right.Y, left.Z - right.Z);
    public static Vector3 operator *(Vector3 value, float amount) =>
        new(value.X * amount, value.Y * amount, value.Z * amount);
    public static Vector3 operator /(Vector3 value, float amount) =>
        new(value.X / amount, value.Y / amount, value.Z / amount);
    public static bool operator ==(Vector3? left, Vector3? right) =>
        ReferenceEquals(left, right) || left is not null && left.Equals(right);
    public static bool operator !=(Vector3? left, Vector3? right) => !(left == right);
    public bool Equals(Vector3? other) => other is not null && X == other.X && Y == other.Y && Z == other.Z;
    public override bool Equals(object? other) => other is Vector3 value && Equals(value);
    public override int GetHashCode() => HashCode.Combine(X, Y, Z);
    public override string ToString() => $"{X} {Y} {Z}";

    public static implicit operator MintVector3(Vector3 value) => new(value.X, value.Y, value.Z);
    public static implicit operator Vector3(MintVector3 value) => new(value.X, value.Y, value.Z);
}

public struct Color
{
    public int Red;
    public int Green;
    public int Blue;
    public int Alpha;

    public Color(int red, int green, int blue) : this(red, green, blue, 255) { }
    public Color(int red, int green, int blue, int alpha) =>
        (Red, Green, Blue, Alpha) = (red, green, blue, alpha);
    public Color(int packed) : this(packed & 255, packed >> 8 & 255, packed >> 16 & 255, packed >> 24 & 255) { }
    public int ToInt32() => Red | Green << 8 | Blue << 16 | Alpha << 24;
}

public struct HeadOverlay
{
    public byte Index;
    public float Opacity;
    public byte Color;
    public byte SecondaryColor;
}

public struct HeadBlend
{
    public byte ShapeFirst;
    public byte ShapeSecond;
    public byte ShapeThird;
    public byte SkinFirst;
    public byte SkinSecond;
    public byte SkinThird;
    public float ShapeMix;
    public float SkinMix;
    public float ThirdMix;
}

public struct Decoration
{
    public uint Collection;
    public uint Overlay;
}

public struct ComponentVariation
{
    public int Drawable;
    public int Texture;
    public int Palette;

    public ComponentVariation(int drawable, int texture) : this(drawable, texture, 0) { }
    public ComponentVariation(int drawable, int texture, int palette) =>
        (Drawable, Texture, Palette) = (drawable, texture, palette);
}
