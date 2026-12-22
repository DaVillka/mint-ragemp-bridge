using System.Globalization;
using System.Reflection;
using Mint.Server.Entities;
using Mint.Server.Players;
using Mint.Server.Values;
using Newtonsoft.Json.Linq;
using M = Mint.Server.Server;

namespace GTANetworkAPI;

/// <summary>One script host per MiNT resource. Only explicitly attributed methods are exposed.</summary>
public sealed class RageScriptHost : IDisposable
{
    public const BindingFlags Methods = BindingFlags.Public | BindingFlags.NonPublic
        | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;
    internal const string Prefix = "mint:ragemp:";
    private sealed record Handler(object Target, MethodInfo Method, ParameterInfo[] Parameters);
    private readonly Dictionary<Event, List<Handler>> _events = new();
    private readonly Dictionary<string, List<Handler>> _remote = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (object Target, MethodInfo Method, CommandAttribute Command)> _commands = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<IDisposable> _ownedScripts = new();
    private readonly Action<string, Exception> _onError;
    private bool _bound;
    private bool _disposed;

    public int EventCount => _remote.Count;
    public int CommandCount => _commands.Count;
    public IEnumerable<Event> ServerEvents => _events.Keys;

    public RageScriptHost(Action<string, Exception> onError = null)
    {
        _onError = onError ?? ((name, e) => Console.Error.WriteLine($"[RAGE] {name}: {e.GetBaseException()}"));
        try { NAPI.Initialize(_onError); }
        catch { NAPI.Shutdown(); throw; }
    }

    public static void ConfigureScriptValues(ScriptValueConfiguration values) =>
        values.Register<Vector3>(v => new Mint.Server.Shared.Vector3(v.X, v.Y, v.Z), DecodeVector);

    public static bool IsHandler(MethodInfo method) => method.IsDefined(typeof(ServerEventAttribute))
        || method.IsDefined(typeof(RemoteEventAttribute)) || method.IsDefined(typeof(CommandAttribute));

    public void Load(IEnumerable<Assembly> assemblies, Func<Type, int> startupOrder = null)
    {
        CheckRegistration();
        foreach (var type in assemblies.Distinct().SelectMany(assembly => assembly.GetTypes())
            .Where(type => !type.ContainsGenericParameters && (!type.IsAbstract || type.IsSealed)
                && (typeof(Script).IsAssignableFrom(type) || type.GetMethods(Methods).Any(IsHandler)))
            .OrderBy(type => startupOrder?.Invoke(type) ?? 0).ThenBy(type => type.FullName, StringComparer.Ordinal))
        {
            object instance = null;
            if (typeof(Script).IsAssignableFrom(type) || type.GetMethods(Methods).Any(m => !m.IsStatic && IsHandler(m)))
            {
                instance = Activator.CreateInstance(type, nonPublic: true);
                if (instance is IDisposable disposable) _ownedScripts.Add(disposable);
            }
            Register(type, instance);
        }
    }

    private void CheckRegistration()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (_bound) throw new InvalidOperationException("Handlers must be registered before binding.");
    }

    public void Register(Type type, object instance)
    {
        CheckRegistration();
        foreach (var method in type.GetMethods(Methods).Where(IsHandler).OrderBy(m => m.MetadataToken))
        {
            var handler = new Handler(method.IsStatic ? null : instance, method, method.GetParameters());
            if (method.ContainsGenericParameters || (!method.IsStatic && !type.IsInstanceOfType(instance))
                || handler.Parameters.Any(p => p.ParameterType.IsByRef))
                throw new InvalidOperationException($"Invalid handler {type.FullName}.{method.Name}.");
            foreach (var server in method.GetCustomAttributes<ServerEventAttribute>())
            {
                if (typeof(Task).IsAssignableFrom(method.ReturnType) || method.ReturnType == typeof(ValueTask)
                    || method.IsDefined(typeof(System.Runtime.CompilerServices.AsyncStateMachineAttribute)))
                    throw new NotSupportedException($"ServerEvent {method.Name} must be synchronous. Schedule work using NAPI.Task.");
                if (!_events.TryGetValue(server.EventId, out var list)) _events.Add(server.EventId, list = []);
                list.Add(handler);
            }
            foreach (var remote in method.GetCustomAttributes<RemoteEventAttribute>())
            {
                var name = string.IsNullOrEmpty(remote.Name) ? method.Name : remote.Name;
                if (name.StartsWith(Prefix, StringComparison.Ordinal))
                    throw new InvalidOperationException($"Reserved bridge event {name}.");
                if (!_remote.TryGetValue(name, out var list)) _remote.Add(name, list = []);
                list.Add(handler);
            }
            foreach (var command in method.GetCustomAttributes<CommandAttribute>())
            {
                if (string.IsNullOrEmpty(command.Command)) command.CommandString = method.Name;
                _commands.Add(command.Command, (handler.Target, method, command));
                foreach (var alias in (command.Alias ?? "").Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries))
                    _commands.Add(alias, (handler.Target, method, command));
            }
        }
    }

    public bool TryGetCommand(string name, out (object Target, MethodInfo Method, CommandAttribute Command) handler) =>
        _commands.TryGetValue(name, out handler);

    internal bool Handles(Event name) => _events.ContainsKey(name);

    public void Dispatch(Event name, params object[] arguments)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (!_events.TryGetValue(name, out var handlers)) return;
        foreach (var handler in handlers)
        {
            try
            {
                var parameters = handler.Parameters;
                if (parameters.Length > arguments.Length) throw new TargetParameterCountException(handler.Method.Name);
                var values = parameters.Length == 0 ? Array.Empty<object>() : new object[parameters.Length];
                for (var i = 0; i < values.Length; i++)
                    values[i] = ConvertArgument(arguments[i], parameters[i].ParameterType);
                handler.Method.Invoke(handler.Target, values);
            }
            catch (Exception error) when (name != Event.ResourceStart)
            {
                _onError($"{name} ({handler.Method.DeclaringType}.{handler.Method.Name})", error.GetBaseException());
            }
        }
    }

    public void BindClientEvents(Func<IPlayer, bool> authorize, Func<IPlayer, Player> wrap, Action<string, Exception> onError)
    {
        CheckRegistration();
        ArgumentNullException.ThrowIfNull(authorize);
        ArgumentNullException.ThrowIfNull(wrap);
        ArgumentNullException.ThrowIfNull(onError);
        _bound = true;
        foreach (var name in _remote.Keys)
            M.Events.OnClientAsync(name, (player, arguments, cancellation) =>
                DispatchRemote(name, player, arguments, authorize, wrap, onError, cancellation));
    }

    internal async Task DispatchRemote(string name, IPlayer player, object[] arguments, Func<IPlayer, bool> authorize,
        Func<IPlayer, Player> wrap, Action<string, Exception> onError, CancellationToken cancellation)
    {
        if (!_remote.TryGetValue(name, out var handlers)) return;
        foreach (var handler in handlers)
        {
            if (_disposed || cancellation.IsCancellationRequested || !authorize(player)) return;
            try
            {
                var values = BindArguments(handler.Method, arguments, wrap(player));
                await InvokeAsync(handler.Method, handler.Target, values);
            }
            catch (Exception error) { onError(name, error); }
        }
    }

    private static async Task InvokeAsync(MethodInfo method, object target, object[] values)
    {
        var result = method.Invoke(target, values);
        if (result is Task task) await task;
        else if (result is ValueTask valueTask) await valueTask;
    }

    internal async Task<bool> ExecuteCommand(Player player, string line, Func<Player, CommandAttribute, bool> authorize)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        var words = line.Trim().TrimStart('/').Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
        if (words.Length == 0 || !TryGetCommand(words[0], out var handler) || !authorize(player, handler.Command))
            return false;
        var parameters = handler.Method.GetParameters();
        var arguments = words.Skip(1).Cast<object>().ToArray();
        if (handler.Command.GreedyArg && parameters.Length > 1 && parameters[^1].ParameterType == typeof(string)
            && arguments.Length >= parameters.Length - 1)
            arguments = arguments.Take(parameters.Length - 2)
                .Append(string.Join(" ", arguments.Skip(parameters.Length - 2))).ToArray();
        var values = BindArguments(handler.Method, arguments, player);
        await InvokeAsync(handler.Method, handler.Target, values);
        return true;
    }

    public void Tick()
    {
        if (_disposed) return;
        NAPI.Tick();
        Dispatch(Event.Update);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try
        {
            NAPI.Shutdown();
            for (var i = _ownedScripts.Count - 1; i >= 0; i--)
            {
                try { _ownedScripts[i].Dispose(); }
                catch (Exception error) { _onError("Dispose", error); }
            }
        }
        finally
        {
            _ownedScripts.Clear();
            _events.Clear();
            _remote.Clear();
            _commands.Clear();
            try { EntityFactory.Clear(); }
            finally { RAGE.Entities.ResetFactories(); }
        }
    }

    public static GTANetworkAPI.Vector3 DecodeVector(object value)
    {
        if (value is not global::Mint.Server.Shared.Vector3 vector || !vector.IsFinite
            || !float.IsFinite((float)vector.X) || !float.IsFinite((float)vector.Y) || !float.IsFinite((float)vector.Z))
            throw new ArgumentException("Invalid vector metadata");
        return new GTANetworkAPI.Vector3(vector.X, vector.Y, vector.Z);
    }

    public static object[] BindArguments(MethodInfo method, object[] arguments, object sender)
    {
        var parameters = method.GetParameters();
        if (parameters.Length == 0 || (sender != null && !parameters[0].ParameterType.IsInstanceOfType(sender)))
            throw new ArgumentException($"Invalid sender parameter in {method.Name}");
        var values = new object[parameters.Length];
        values[0] = sender;
        var cursor = 0;
        for (var index = 1; index < parameters.Length; index++)
        {
            var parameter = parameters[index];
            if (parameter.IsDefined(typeof(ParamArrayAttribute)))
            {
                var element = parameter.ParameterType.GetElementType();
                var tail = Array.CreateInstance(element, arguments.Length - cursor);
                for (var item = 0; cursor < arguments.Length; item++, cursor++)
                    tail.SetValue(ConvertArgument(arguments[cursor], element), item);
                values[index] = tail;
            }
            else if (cursor < arguments.Length) values[index] = ConvertArgument(arguments[cursor++], parameter.ParameterType);
            else if (parameter.HasDefaultValue) values[index] = parameter.DefaultValue;
            else throw new ArgumentException($"Missing {parameter.Name}");
        }
        if (cursor != arguments.Length) throw new ArgumentException("Too many arguments");
        return values;
    }

    public static object ConvertArgument(object value, Type type)
    {
        var nullable = Nullable.GetUnderlyingType(type);
        if (value is null)
            return !type.IsValueType || nullable != null ? null : throw new ArgumentException("Null value type");
        type = nullable ?? type;
        if (value is double doubleValue && !double.IsFinite(doubleValue)
            || value is float floatValue && !float.IsFinite(floatValue))
            throw new ArgumentException("Non-finite numeric value");
        if (type == typeof(object) && value is long integer && integer >= int.MinValue && integer <= int.MaxValue)
            return (int)integer;
        if (type == typeof(Vector3) && value is Mint.Server.Shared.Vector3) return DecodeVector(value);
        if (value is IBaseObject native) value = EntityFactory.Wrap(native);
        if (type.IsInstanceOfType(value)) return value;
        try
        {
            if (typeof(GTANetworkAPI.Entity).IsAssignableFrom(type)) throw new ArgumentException("Entity type mismatch");
            if (type == typeof(string)) throw new ArgumentException("Expected string");
            if (type.IsEnum) return Enum.ToObject(type, ConvertArgument(value, Enum.GetUnderlyingType(type)));
            if (type.IsArray && value is System.Collections.IEnumerable sequence && value is not string)
            {
                var items = sequence.Cast<object>().ToArray();
                var element = type.GetElementType();
                var result = Array.CreateInstance(element, items.Length);
                for (var i = 0; i < items.Length; i++) result.SetValue(ConvertArgument(items[i], element), i);
                return result;
            }
            if (type.IsPrimitive || type == typeof(decimal))
            {
                if (value is double number
                    && type != typeof(float) && type != typeof(double) && type != typeof(decimal) && Math.Truncate(number) != number)
                    throw new ArgumentException("Invalid numeric value");
                var converted = Convert.ChangeType(value, type, CultureInfo.InvariantCulture);
                if (converted is double convertedDouble && !double.IsFinite(convertedDouble)
                    || converted is float convertedFloat && !float.IsFinite(convertedFloat))
                    throw new ArgumentException("Non-finite numeric value");
                return converted;
            }
            return JToken.FromObject(value).ToObject(type);
        }
        catch (Exception error) when (error is FormatException or OverflowException or InvalidCastException
            or Newtonsoft.Json.JsonException)
        {
            throw new ArgumentException($"Invalid {type.Name} argument", error);
        }
    }
}
