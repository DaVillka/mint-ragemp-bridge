namespace GTANetworkMethods;

internal static class ServerScheduler
{
    private readonly record struct Scheduled(Action Callback, TaskCompletionSource<object> Waiter);
    private static readonly PriorityQueue<Scheduled, (long Due, long Sequence)> Pending = new();
    private static long sequence;
    private static long generation;
    private static bool running;
    private static Action<string, Exception> report;

    public static void Initialize(Action<string, Exception> onError)
    {
        lock (Pending)
        {
            report = onError ?? ((name, error) => Console.Error.WriteLine($"{name} failed: {error}"));
            sequence = 0;
            running = true;
        }
    }
    public static void Shutdown()
    {
        TaskCompletionSource<object>[] waiters;
        lock (Pending)
        {
            running = false;
            report = null;
            generation++;
            waiters = Pending.UnorderedItems.Select(entry => entry.Element.Waiter).Where(item => item != null).ToArray();
            Pending.Clear();
        }
        // Completion can resume mod code, so never run it under the queue lock.
        foreach (var waiter in waiters) waiter.TrySetCanceled();
    }
    public static void Tick()
    {
        long tickGeneration;
        long lastSequence;
        var now = Environment.TickCount64;
        lock (Pending) { tickGeneration = generation; lastSequence = sequence; }
        while (true)
        {
            Scheduled item;
            Action<string, Exception> onError;
            lock (Pending)
            {
                if (!running || generation != tickGeneration || !Pending.TryPeek(out item, out var priority)
                    || priority.Due > now || priority.Sequence > lastSequence) return;
                Pending.Dequeue();
                onError = report;
            }
            try
            {
                if (item.Waiter != null) item.Waiter.TrySetResult(null);
                else item.Callback();
            }
            catch (Exception error) { onError("NAPI.Task.Run", error); }
        }
    }

    public static void Run(Action task, long delayTime = 0)
    {
        ArgumentNullException.ThrowIfNull(task);
        Schedule(new(task, null), delayTime);
    }

    // An async lambda converted to Action would throw cancellation out of async void on resource stop.
    public static void Run(Func<System.Threading.Tasks.Task> task, long delayTime = 0)
    {
        ArgumentNullException.ThrowIfNull(task);
        Run(() => { _ = Observe(task, report); }, delayTime);
    }

    private static async System.Threading.Tasks.Task Observe(Func<System.Threading.Tasks.Task> task, Action<string, Exception> onError)
    {
        try { await task(); }
        catch (OperationCanceledException) { }
        catch (Exception error) { onError("NAPI.Task.Run", error); }
    }

    public static System.Threading.Tasks.Task<object> WaitForMainThread(long delayTime = 0)
    {
        // Deliberately complete inline on the server tick, including for delay zero.
        var waiter = new TaskCompletionSource<object>();
        Schedule(new(null, waiter), delayTime);
        return waiter.Task;
    }

    private static void Schedule(Scheduled item, long delayTime)
    {
        if (delayTime < 0) throw new ArgumentOutOfRangeException(nameof(delayTime));
        lock (Pending)
        {
            if (!running) throw new InvalidOperationException("RAGE resource scheduler is not running");
            Pending.Enqueue(item, (checked(Environment.TickCount64 + delayTime), ++sequence));
        }
    }
}
