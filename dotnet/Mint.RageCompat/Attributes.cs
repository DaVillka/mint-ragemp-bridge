#nullable enable
using System;

namespace GTANetworkAPI;

public abstract class Script { }

[AttributeUsage(AttributeTargets.Method, AllowMultiple = true)]
public sealed class ServerEventAttribute(Event eventId) : Attribute
{
    public Event EventId = eventId;
    public Event Event => EventId;
}

[AttributeUsage(AttributeTargets.Method, AllowMultiple = true)]
public sealed class RemoteEventAttribute : Attribute
{
    public string RemoteEventString;
    public Type? CastToType;
    public ulong NameHash;
    public string Name => RemoteEventString;

    public RemoteEventAttribute() : this(string.Empty) { }
    public RemoteEventAttribute(string name) => RemoteEventString = name;
    public RemoteEventAttribute(string name, Type castToType) : this(name) => CastToType = castToType;
}

[AttributeUsage(AttributeTargets.Method, AllowMultiple = true)]
public sealed class CommandAttribute : Attribute
{
    public string CommandString;
    public string CommandHelpText;
    public string Command => CommandString;
    public bool GreedyArg { get; set; }
    public bool SensitiveInfo { get; set; }
    public bool ACLRequired { get; set; }
    public string Alias { get; set; } = string.Empty;
    public string ArgumentConverter { get; set; } = string.Empty;
    public bool Hide { get; set; }
    public string Description { get; set; } = string.Empty;
    public string Group { get; set; } = string.Empty;

    public CommandAttribute() : this(string.Empty) { }
    public CommandAttribute(string command) : this(command, string.Empty) { }
    public CommandAttribute(string command, string helpText)
    {
        CommandString = command;
        CommandHelpText = helpText;
    }
}

public sealed class CancelEventArgs : EventArgs
{
    public CancelEventArgs() { }
    public CancelEventArgs(bool cancel) => Cancel = cancel;
    public bool Cancel { get; set; }
}
