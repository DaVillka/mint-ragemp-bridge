import { labelLosKey } from './entities.js';

function hitLabelPed(hit, anchor) {
    const ped = hit?.entity;
    if (ped?.type !== 'ped' || !ped.valid) return false;
    // The target can be inside the NPC carrying the label. Only accept a
    // matching origin, never a hit on an intervening ped or world geometry.
    const pos = ped.position;
    return (pos.x - anchor.x) ** 2 + (pos.y - anchor.y) ** 2 + (pos.z - anchor.z) ** 2 <= 0.01;
}

export function labelProbeSettings(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)
        || Object.keys(options).some(key => !['maxPending', 'retryMs', 'expiryMs'].includes(key)))
        throw new TypeError('Invalid labelLos settings');
    const { maxPending = 8, retryMs = 100, expiryMs = 250 } = options;
    if (![maxPending, retryMs, expiryMs].every(Number.isSafeInteger) || maxPending < 1 || maxPending > 8
        || retryMs < 1 || expiryMs < retryMs || expiryMs > 60000)
        throw new RangeError('labelLos requires 1..8 pending probes and 1 <= retryMs <= expiryMs <= 60000');
    return { maxPending, retryMs, expiryMs };
}

// Keep the authoritative label and its font; only suppress its local composed frame.
export function createLabelOcclusion(mint, entities, raycasting, options) {
    const { maxPending, retryMs, expiryMs } = labelProbeSettings(options);
    const states = new Map();
    const candidates = new Set();
    let labels = [];
    let tick;
    let disposed = false;
    let cursor = 0;
    let pending = 0;
    const enabled = host => host?.valid && entities.wrap(host)?.los === true;
    function remove(host) {
        states.delete(host);
        if (candidates.delete(host)) labels = null;
    }
    function update(host) {
        if (typeof mint.TextLabel === 'function' && !(host instanceof mint.TextLabel)) return;
        if (!enabled(host)) { remove(host); return; }
        if (!candidates.has(host)) {
            candidates.add(host);
            labels = null;
        }
    }
    function refresh(host) {
        if (disposed) return;
        if (host === undefined) {
            for (const label of mint.TextLabel?.all ?? []) update(label);
        } else update(host);
        if (tick === undefined && candidates.size) tick = mint.everyTick(frame);
    }
    function clear() {
        states.clear();
        candidates.clear();
        labels = [];
        if (tick !== undefined) mint.clearEveryTick(tick);
        tick = undefined;
        cursor = 0;
    }
    function frame() {
        if (disposed) return;
        // Keep a stable traversal when a callback changes the candidate set mid-frame.
        const current = labels ??= [...candidates];
        if (!current.length) { clear(); return; }
        const now = Date.now();
        let camera, ignored;
        const start = cursor % current.length;
        for (let index = 0; index < current.length; index++) {
            const host = current[(start + index) % current.length];
            if (!enabled(host)) { remove(host); continue; }
            if (!host.isStreamedIn || !host.visible) { states.delete(host); continue; }
            if (typeof host.hideThisFrame !== 'function') {
                throw new Error('Label LOS requires MiNT TextLabel.hideThisFrame');
            }
            let state = states.get(host);
            if (!state) states.set(host, state = { visible: false, checked: 0, retry: 0, pending: false });
            if (!state.visible || now - state.checked > expiryMs) host.hideThisFrame();
            if (state.pending || pending >= maxPending || now < state.retry) continue;
            camera ??= mint.getCamPos();
            state.pending = true;
            pending++;
            cursor = (start + index + 1) % current.length;
            ignored ??= mint.Player.local?.scriptID ?? 0;
            // Async probes are bounded; labels remain hidden until a successful clear sample.
            Promise.resolve().then(() => {
                if (disposed || states.get(host) !== state) return;
                return raycasting.testPointToPointAsync(camera, host.pos, ignored, -1);
            }).then(hit => {
                if (disposed || states.get(host) !== state || !enabled(host)) return;
                state.visible = hit === undefined || hitLabelPed(hit, host.pos);
                state.checked = Date.now();
                state.retry = state.checked + retryMs;
            }, error => {
                if (disposed || states.get(host) !== state) return;
                state.visible = false;
                state.retry = Date.now() + 1000;
                mint.logError(`RAGE label LOS: ${error?.message ?? error}`);
            }).finally(() => { state.pending = false; pending--; });
        }
        if (!candidates.size) clear();
    }
    const meta = (host, key) => { if (key === labelLosKey) refresh(host); };
    const listeners = [['baseObjectCreate', refresh], ['gameEntityCreate', refresh],
        ['baseObjectRemove', remove], ['syncedMetaChange', meta],
        ['connectionComplete', () => refresh()], ['disconnect', clear]];
    for (const [name, callback] of listeners) mint.on(name, callback);
    refresh();
    return { refresh, dispose() {
        if (disposed) return;
        disposed = true;
        clear();
        for (const [name, callback] of listeners) mint.off(name, callback);
    } };
}
