import { Vector3, unsupported } from './shared.js';

const position = value => {
    if (value === null || typeof value !== 'object' || (Array.isArray(value) && value.length !== 3)) {
        throw new TypeError('Raycast position must contain three finite coordinates');
    }
    return new Vector3(value);
};

export function createRaycasting(natives, entities, ensureActive, timers) {
    const pending = new Set();
    let disposed = false;
    function check() {
        ensureActive();
        if (disposed) throw new Error('Raycasting is disposed');
    }
    function ignoredHandle(ignoreEntity) {
        let ignored = ignoreEntity ?? 0;
        if (typeof ignored === 'object') {
            const host = entities.unwrap(ignored);
            if (host === ignored) throw new TypeError('Raycast ignoreEntity must be a RAGE entity or GTA handle');
            if (!host.valid || !Number.isInteger(host.scriptID) || host.scriptID <= 0) {
                throw new Error('Ignored raycast entity must be valid and streamed in');
            }
            ignored = host.scriptID;
        }
        if (!Number.isInteger(ignored) || ignored < 0 || ignored > 0x7fffffff) {
            throw new RangeError('Raycast ignoreEntity handle must be 0..2147483647');
        }
        return ignored;
    }
    function exclusions(ignoreEntity) {
        if (!Array.isArray(ignoreEntity)) return ignoredHandle(ignoreEntity);
        const handles = new Set();
        for (const entity of ignoreEntity) {
            const handle = ignoredHandle(entity);
            if (handle) handles.add(handle);
        }
        return handles.size > 1 ? handles : handles.values().next().value ?? 0;
    }
    function launch(name, start, end, flags, radius, ignored) {
        const probe = radius === undefined
            ? natives[name](start.x, start.y, start.z, end.x, end.y, end.z, flags, ignored, 7)
            : natives[name](start.x, start.y, start.z, end.x, end.y, end.z, radius, flags, ignored, 7);
        if (!Number.isInteger(probe) || probe === 0) throw new Error('Failed to start raycast');
        return probe;
    }
    function start(name, startPos, endPos, ignoreEntity, flags, radius) {
        check();
        const start = position(startPos);
        const end = position(endPos);
        if (Array.isArray(flags) && flags.length) {
            let mask = 0;
            for (const flag of flags) {
                if (!Number.isInteger(flag) || flag < -0x80000000 || flag > 0x7fffffff)
                    throw new RangeError('Raycast flags must contain signed 32-bit bitmasks');
                mask |= flag;
            }
            flags = mask;
        }
        if (!Number.isInteger(flags) || flags < -0x80000000 || flags > 0x7fffffff) {
            throw new RangeError('Raycast flags must be a signed 32-bit integer bitmask');
        }
        const ignored = exclusions(ignoreEntity);
        for (const method of [name, 'getShapeTestResultIncludingMaterial']) {
            if (typeof natives[method] !== 'function') return unsupported(`MiNT native ${method}`);
        }
        if (typeof ignored === 'number') return launch(name, start, end, flags, radius, ignored);
        const first = ignored.values().next().value;
        return {
            id: launch(name, start, end, flags, radius, first),
            ignored, first,
            retry: handle => launch(name, start, end, flags, radius, handle),
        };
    }
    function read(probe) {
        if (typeof probe === 'number') return natives.getShapeTestResultIncludingMaterial(probe);
        for (;;) {
            const tuple = natives.getShapeTestResultIncludingMaterial(probe.id);
            if (tuple[0] !== 2 || !tuple[1] || !probe.ignored.has(tuple[5])) return tuple;

            // GTA excludes one entity (including its associated physics instances) per test.
            // Restart the original shape once. Advancing past a blocker could skip a valid
            // overlapping hit, and combining results across async frames would be ambiguous.
            if (!probe.retry || tuple[5] === probe.first) {
                return unsupported('raycasting through multiple ignored entities',
                    'GTA cannot resolve the first valid hit. Narrow the collision flags or the exclusion list');
            }
            probe.id = probe.retry(tuple[5]);
            probe.retry = null;
        }
    }
    function result(tuple) {
        const [, hit, endCoords, surfaceNormal, material, handle] = tuple;
        if (!hit) return undefined;

        let entity = handle;
        if (handle !== 0) {
            for (const name of ['players', 'vehicles', 'peds', 'objects']) {
                const wrapped = entities.pools[name].atHandle(handle);
                if (wrapped) { entity = wrapped; break; }
            }
        }
        return { position: new Vector3(endCoords), surfaceNormal: new Vector3(surfaceNormal), entity, material };
    }
    function capsuleRadius(value) {
        if (!Number.isFinite(value) || value <= 0 || value > 3.402823466e38)
            throw new RangeError('Capsule radius must be a positive finite float');
        return value;
    }
    function probeSync(method, startPos, endPos, ignoreEntity, flags, radius) {
        const probe = start(method, startPos, endPos, ignoreEntity, flags, radius);
        const tuple = read(probe);
        if (tuple[0] !== 2) throw new Error(`Synchronous raycast did not complete (status ${tuple[0]})`);
        return result(tuple);
    }
    function probeAsync(method, startPos, endPos, ignoreEntity, flags, timeout, radius) {
        check();
        if (!Number.isInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) {
            throw new RangeError('Raycast timeout must be 0..2147483647 milliseconds');
        }
        for (const name of ['everyTick', 'clearEveryTick', 'setTimeout', 'clearTimeout']) {
            if (typeof timers?.[name] !== 'function') return unsupported(`asynchronous raycasting requires MiNT ${name}`);
        }
        const probe = start(method, startPos, endPos, ignoreEntity, flags, radius);
        return new Promise((resolve, reject) => {
            let tick;
            let timer;
            const finish = (error, value) => {
                if (!pending.delete(finish)) return;
                try { if (tick !== undefined) timers.clearEveryTick(tick); }
                catch (failure) { error ??= failure; }
                try { if (timer !== undefined) timers.clearTimeout(timer); }
                catch (failure) { error ??= failure; }
                if (error) reject(error);
                else resolve(value);
            };
            const poll = () => {
                if (!pending.has(finish)) return;
                try {
                    check();
                    const tuple = read(probe);
                    if (tuple[0] === 1) return;
                    if (tuple[0] !== 2) throw new Error(`Asynchronous raycast is invalid or expired (status ${tuple[0]})`);
                    finish(null, result(tuple));
                } catch (error) { finish(error); }
            };
            pending.add(finish);
            try {
                timer = timers.setTimeout(() => finish(new Error('Asynchronous raycast timed out')), timeout);
                tick = timers.everyTick(poll);
                poll();
            } catch (error) { finish(error); }
        });
    }
    return {
        testPointToPoint(startPos, endPos, ignoreEntity = null, flags = -1) {
            return probeSync('startExpensiveSynchronousShapeTestLosProbe', startPos, endPos, ignoreEntity, flags);
        },
        testCapsule(startPos, endPos, radius, ignoreEntity = null, flags = -1) {
            return probeSync('startShapeTestCapsule', startPos, endPos, ignoreEntity, flags, capsuleRadius(radius));
        },
        testPointToPointAsync(startPos, endPos, ignoreEntity = null, flags = -1, timeout = 2000) {
            return probeAsync('startShapeTestLosProbe', startPos, endPos, ignoreEntity, flags, timeout);
        },
        testCapsuleAsync(startPos, endPos, radius, ignoreEntity = null, flags = -1, timeout = 2000) {
            return probeAsync('startShapeTestCapsule', startPos, endPos, ignoreEntity, flags, timeout, capsuleRadius(radius));
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            // GTA expires abandoned probes; stop polling before their handles can be reused.
            for (const finish of [...pending]) finish(new Error('Raycasting is disposed'));
        },
    };
}
