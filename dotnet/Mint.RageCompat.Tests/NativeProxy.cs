using System.Reflection;

public class NativeProxy : DispatchProxy
{
    public Dictionary<string, object?> Values { get; } = [];
    public Dictionary<string, object?> Data { get; } = [];
    public Dictionary<string, Func<object?[], object?>> Responses { get; } = [];
    public (string Name, object?[] Arguments)? LastCall { get; private set; }
    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        var method = targetMethod ?? throw new InvalidOperationException();
        args ??= [];
        if (method.Name.StartsWith("get_")) return Values[method.Name[4..]];
        if (method.Name.StartsWith("set_")) { Values[method.Name[4..]] = args[0]; return null; }
        if (method.Name == "SetData") { Data[(string)args[0]!] = args[1]; return null; }
        if (method.Name == "GetData")
        {
            var found = Data.TryGetValue((string)args[0]!, out var value);
            args[1] = value;
            return found;
        }
        if (method.Name == "GetHashCode") return System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(this);
        LastCall = (method.Name, args);
        if (Responses.TryGetValue(method.Name, out var response)) return response(args);
        return method.ReturnType == typeof(void) ? null : throw new NotSupportedException(method.Name);
    }
}
