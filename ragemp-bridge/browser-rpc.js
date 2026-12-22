// Bidirectional RPC over the existing WebView event transport. Each page has its
// own request IDs so a late reply from a previous navigation cannot satisfy a new call.
export function createBrowserRpc(send, invoke, timers) {
    const session = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const pending = new Map();
    const incoming = new Set();
    let sequence = 0;
    let generation = 0;
    let disposed = false;
    const validID = id => typeof id === 'string' && id.length > 0 && id.length <= 128;
    const validName = name => typeof name === 'string' && name.length > 0 && name.length <= 128
        && !name.includes('\0') && !name.startsWith('mint:ragemp:');
    function reset(reason = 'Browser navigated') {
        generation++;
        incoming.clear();
        for (const request of pending.values()) {
            timers.clearTimeout(request.timer);
            request.reject(new Error(reason));
        }
        pending.clear();
    }
    return {
        session,
        hasPending: id => pending.has(id),
        call(name, ...args) {
            if (disposed) return Promise.reject(new Error('Browser RPC is disposed'));
            if (!validName(name)) return Promise.reject(new TypeError('Invalid browser procedure name'));
            if (pending.size >= 128) return Promise.reject(new Error('Too many pending browser procedures'));
            const id = `${session}:${++sequence}`;
            return new Promise((resolve, reject) => {
                const timer = timers.setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`Browser procedure timed out: ${name}`));
                }, 30000);
                pending.set(id, { resolve, reject, timer });
                try { send('request', id, name, args); }
                catch (error) {
                    pending.delete(id);
                    timers.clearTimeout(timer);
                    reject(error);
                }
            });
        },
        async receiveRequest(id, name, args) {
            if (disposed || !validID(id) || !validName(name) || !Array.isArray(args) || incoming.has(id)) return;
            const current = generation;
            const reply = (success, value) => {
                if (!disposed && current === generation) send('response', id, success, value);
            };
            if (incoming.size >= 128) { reply(false, 'Too many active browser procedures'); return; }
            incoming.add(id);
            try { reply(true, await invoke(name, args)); }
            catch (error) {
                // Navigation can close the transport while an async procedure completes.
                // If the error response cannot be delivered either, the caller times out.
                try { reply(false, String(error?.message ?? error).slice(0, 1024)); }
                catch { /* The page/transport is no longer available. */ }
            }
            finally { if (current === generation) incoming.delete(id); }
        },
        receiveResponse(id, success, value) {
            if (!validID(id) || typeof success !== 'boolean') return;
            const request = pending.get(id);
            if (!request) return;
            pending.delete(id);
            timers.clearTimeout(request.timer);
            if (success) request.resolve(value);
            else request.reject(new Error(typeof value === 'string' ? value : 'Browser procedure failed'));
        },
        reset,
        dispose() { reset('Browser RPC is disposed'); disposed = true; },
    };
}
