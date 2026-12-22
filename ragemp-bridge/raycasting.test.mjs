import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEntities } from './entities.js';
import { createRaycasting } from './raycasting.js';
import { Vector3 } from './shared.js';

function fixture(ensureActive = () => {}) {
    class Player {
        static all = [];
        valid = true;
        scriptID = 91;
    }
    const player = new Player();
    Player.all.push(player);
    const entities = createEntities({ Player }, 'client');
    const calls = [];
    const state = { probe: 123, result: [2, true, { x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 1 }, 456, 91] };
    const natives = {
        startExpensiveSynchronousShapeTestLosProbe(...args) { calls.push(['start', ...args]); return state.probe; },
        startShapeTestLosProbe(...args) { calls.push(['asyncStart', ...args]); return state.probe; },
        getShapeTestResultIncludingMaterial(handle) { calls.push(['result', handle]); return state.result; },
    };
    let nextId = 0;
    const ticks = new Map();
    const timeouts = new Map();
    const timers = {
        everyTick(callback) { const id = nextId++; ticks.set(id, callback); return id; },
        clearEveryTick(id) { ticks.delete(id); },
        setTimeout(callback, delay) { const id = nextId++; timeouts.set(id, { callback, delay }); return id; },
        clearTimeout(id) { timeouts.delete(id); },
    };
    const api = createRaycasting(natives, entities, ensureActive, timers);
    return { api, calls, state, natives, entities, player, wrapped: entities.wrap(player), ticks, timeouts, timers };
}

test('capsule probes preserve radius, flags and material and share cancellation with asynchronous rays', async () => {
    const { api, calls, state, natives, wrapped, ticks, timeouts } = fixture();
    natives.startShapeTestCapsule = (...args) => { calls.push(['capsule', ...args]); return 123; };
    const cast = radius => api.testCapsuleAsync([1, 2, 3], [4, 5, 6], radius, wrapped, 1);
    for (const radius of [0, -1, NaN, Infinity, '1']) assert.throws(() => cast(radius), /radius/);
    assert.equal((await cast(0.5)).material, 456);
    assert.deepEqual(calls[0], ['capsule', 1, 2, 3, 4, 5, 6, 0.5, 1, 91, 7]);
    state.result = [1];
    const pending = cast(1);
    api.dispose();
    await assert.rejects(pending, /disposed/);
    assert.equal(ticks.size, 0);
    assert.equal(timeouts.size, 0);
});

test('synchronous capsule reads exactly once, folds mask arrays and never blocks on pending results', () => {
    const { api, calls, state, natives, wrapped, ticks, timeouts } = fixture();
    natives.startShapeTestCapsule = (...args) => { calls.push(['capsule', ...args]); return 123; };
    const cast = () => api.testCapsule([1, 2, 3], [4, 5, 6], 0.5, [wrapped], [1, 4, 1]);
    assert.equal(cast().entity, wrapped);
    assert.deepEqual(calls, [['capsule', 1, 2, 3, 4, 5, 6, 0.5, 5, 91, 7], ['result', 123]]);
    state.result = [2, false];
    assert.equal(cast(), undefined);
    state.result = [1];
    assert.throws(cast, /status 1/);
    assert.equal(calls.length, 6);
    assert.equal(ticks.size + timeouts.size, 0);
    assert.throws(() => api.testCapsule([], [], -1), /radius/);
    assert.throws(() => api.testCapsule([0, 0, 0], [0, 0, 1], 1, [], [2, NaN]), /bitmask/);
});

test('synchronous raycasts preserve hits, misses, native flags and managed entity identity', () => {
    const { api, calls, state, wrapped } = fixture();
    const start = new Vector3(10, 20, 30);
    const hit = api.testPointToPoint(start, [40, 50, 60], wrapped, 20);
    assert.deepEqual(calls, [['start', 10, 20, 30, 40, 50, 60, 20, 91, 7], ['result', 123]]);
    assert.deepEqual(hit, {
        position: new Vector3(1, 2, 3), surfaceNormal: new Vector3(0, 0, 1), entity: wrapped, material: 456,
    });

    state.result[5] = 999;
    assert.equal(api.testPointToPoint(start, start, 91, 7).entity, 999, 'Unmanaged GTA entities retain their real handle');
    assert.equal(calls.at(-2)[8], 91);
    state.result[5] = 0;
    assert.equal(api.testPointToPoint(start, start).entity, 0, 'World geometry does not create a fake wrapper');
    assert.deepEqual(calls.at(-2), ['start', 10, 20, 30, 10, 20, 30, -1, 0, 7]);
    state.result = [2, false, null, null, 0, 0];
    assert.equal(api.testPointToPoint(start, start, null), undefined);
});

test('asynchronous raycasts poll until completion, preserve materials and clear both callbacks', async () => {
    const { api, calls, state, wrapped, ticks, timeouts } = fixture();
    const hit = state.result;
    state.result = [1];
    const request = api.testPointToPointAsync([1, 2, 3], [4, 5, 6], wrapped, 31);
    assert.deepEqual(calls[0], ['asyncStart', 1, 2, 3, 4, 5, 6, 31, 91, 7]);
    assert.equal([...timeouts.values()][0].delay, 2000);
    const poll = [...ticks.values()][0];
    const expire = [...timeouts.values()][0].callback;
    poll();
    assert.equal(ticks.size, 1);
    state.result = hit;
    poll();
    assert.deepEqual(await request, {
        position: new Vector3(1, 2, 3), surfaceNormal: new Vector3(0, 0, 1), entity: wrapped, material: 456,
    });
    assert.equal(ticks.size, 0);
    assert.equal(timeouts.size, 0);
    const previousCalls = calls.length;
    poll();
    expire();
    assert.equal(calls.length, previousCalls, 'stale callbacks cannot poll a completed handle');
    state.result = [2, false, null, null, 0, 0];
    assert.equal(await api.testPointToPointAsync([0, 0, 0], [0, 0, 1]), undefined);
    assert.equal(ticks.size + timeouts.size, 0, 'immediate completion also releases callbacks');
});

test('asynchronous raycasts reject expired handles, native failures and timeouts with cleanup', async () => {
    for (const failure of ['expired', 'native', 'timeout', 'stopped']) {
        let active = true;
        const { api, state, natives, ticks, timeouts } = fixture(() => {
            if (!active) throw new Error('resource stopped');
        });
        state.result = [1];
        const request = api.testPointToPointAsync([0, 0, 0], [0, 0, 1], null, -1, 50);
        const rejected = assert.rejects(request, new RegExp(failure === 'timeout' ? 'timed out' : failure));
        const poll = [...ticks.values()][0];
        if (failure === 'expired') { state.result = [0]; poll(); }
        if (failure === 'native') {
            natives.getShapeTestResultIncludingMaterial = () => { throw new Error('native failed'); };
            poll();
        }
        if (failure === 'timeout') {
            assert.equal([...timeouts.values()][0].delay, 50);
            [...timeouts.values()][0].callback();
        }
        if (failure === 'stopped') { active = false; poll(); }
        await rejected;
        assert.equal(ticks.size + timeouts.size, 0, failure);
    }
});

test('raycast disposal rejects every pending request and prevents stale polling or new probes', async () => {
    const { api, calls, state, ticks, timeouts } = fixture();
    state.result = [1];
    const rejected = [0, 1].map(() => assert.rejects(
        api.testPointToPointAsync([0, 0, 0], [0, 0, 1]), /disposed/));
    const stale = [...ticks.values(), ...[...timeouts.values()].map(timer => timer.callback)];
    api.dispose();
    api.dispose();
    await Promise.all(rejected);
    assert.equal(ticks.size + timeouts.size, 0);
    const previousCalls = calls.length;
    state.result = [2, true, new Vector3(), new Vector3(), 0, 999];
    for (const callback of stale) callback();
    assert.throws(() => api.testPointToPointAsync([0, 0, 0], [0, 0, 1]), /disposed/);
    assert.throws(() => api.testPointToPoint([0, 0, 0], [0, 0, 1]), /disposed/);
    assert.equal(calls.length, previousCalls);
});

test('async raycast validation and scheduling failures do not leave callbacks behind', async () => {
    const { api, calls, natives, state, timers, ticks, timeouts, entities } = fixture();
    const at = [0, 0, 0];
    for (const timeout of [-1, NaN, Infinity, 0x80000000, 1.5, '5']) {
        assert.throws(() => api.testPointToPointAsync(at, at, null, -1, timeout), /timeout/);
    }
    assert.throws(() => api.testPointToPointAsync(null, at), /coordinates/);
    assert.throws(() => api.testPointToPointAsync(at, at, null, 1.5), /bitmask/);
    assert.throws(() => api.testPointToPointAsync(at, at, -1), /handle/);
    assert.equal(calls.length, 0);
    const noTimers = createRaycasting(natives, entities, () => {});
    assert.throws(() => noTimers.testPointToPointAsync(at, at), /requires MiNT everyTick/);
    assert.equal(calls.length, 0);
    state.probe = 0;
    assert.throws(() => api.testPointToPointAsync(at, at), /Failed to start/);
    state.probe = 123;
    timers.everyTick = () => { throw new Error('tick scheduling failed'); };
    await assert.rejects(api.testPointToPointAsync(at, at), /tick scheduling failed/);
    assert.equal(ticks.size + timeouts.size, 0);
});

test('exclusion lists collapse aliases of one handle and validate the entire list before launch', async () => {
    const { api, calls, natives, wrapped } = fixture();
    const at = [0, 0, 0];
    natives.startShapeTestCapsule = (...args) => { calls.push(['capsule', ...args]); return 123; };
    api.testPointToPoint(at, at, [0, wrapped, null, 91, wrapped], [1, 16]);
    await api.testCapsuleAsync(at, at, 0.5, [91, wrapped, 91], 7);
    await api.testPointToPointAsync(at, at, [null, 0], -1);
    assert.deepEqual(calls.filter(([operation]) => operation !== 'result').map(args => args.slice(-3)),
        [[17, 91, 7], [7, 91, 7], [-1, 0, 7]]);
    const count = calls.length;
    assert.throws(() => api.testCapsule(at, at, 1, [91, wrapped, 92, -1]), /handle/);
    assert.throws(() => api.testPointToPoint(at, at, [0, wrapped, {}]), /RAGE entity/);
    assert.equal(calls.length, count);
});

test('multiple exclusions preserve the nearest valid hit or miss without a redundant probe', () => {
    const { api, calls, state } = fixture();
    const at = [0, 0, 0];
    const end = [1, 2, 3];
    const cast = () => api.testPointToPoint(at, end, [null, 0, 75, 75, 99], [1, 16]);
    assert.equal(cast().entity.handle, 91);
    assert.deepEqual(calls, [['start', ...at, ...end, 17, 75, 7], ['result', 123]]);
    state.result[5] = 0;
    assert.equal(cast().entity, 0);
    state.result = [2, false];
    assert.equal(cast(), undefined);
    assert.equal(calls.length, 6);
});

test('a blocking exclusion retries the entire ray or capsule without stepping past an overlapping target', () => {
    const { api, calls, state, natives, wrapped } = fixture();
    const start = [0, 0, 0];
    const end = [3, 6, 9];
    const excluded = [77, wrapped, 91, 78];
    const blocker = state.result;
    const target = [2, true, blocker[2], { x: 0, y: 1, z: 0 }, 1234, 200];
    natives.startShapeTestCapsule = (...args) => { calls.push(['capsule', ...args]); return 123; };
    let retry = target;
    natives.getShapeTestResultIncludingMaterial = () => calls.at(-1).at(-2) === 77 ? blocker : retry;
    assert.deepEqual(api.testCapsule(start, end, 0.25, excluded, [4, 16]), {
        entity: 200, material: 1234, position: new Vector3(blocker[2]), surfaceNormal: new Vector3(target[3]),
    });
    assert.deepEqual(calls, [77, 91].map(handle => ['capsule', ...start, ...end, 0.25, 20, handle, 7]));
    const ray = () => api.testPointToPoint(start, end, excluded);
    retry = [2, false];
    assert.equal(ray(), undefined);
    assert.deepEqual(calls.slice(-2), [77, 91].map(handle => ['start', ...start, ...end, -1, handle, 7]));
    for (const handle of [77, 91, 78]) {
        const previous = calls.length;
        retry = [...target.slice(0, 5), handle];
        assert.throws(ray, /multiple ignored entities.*not supported/);
        assert.equal(calls.length, previous + 2);
    }
});

test('asynchronous retries snapshot the original shape, exclusions and timeout and advance to the new probe', async () => {
    const { api, calls, state, natives, wrapped, ticks, timeouts } = fixture();
    const excluded = [77, wrapped];
    const start = [0, 1, 2];
    const end = [3, 4, 5];
    const flags = [1, 4];
    const blocker = state.result;
    state.result = [1];
    const cast = api.testPointToPointAsync(start, end, excluded, flags, 40);
    const poll = [...ticks.values()][0];
    const timer = [...timeouts.values()][0];
    start[0] = end[1] = flags[0] = excluded[1] = 500;
    state.probe = 124;
    natives.getShapeTestResultIncludingMaterial = id => {
        calls.push(['result', id]);
        return id === 123 ? blocker : state.result;
    };
    poll();
    assert.deepEqual(calls, [
        ['asyncStart', 0, 1, 2, 3, 4, 5, 5, 77, 7], ['result', 123], ['result', 123],
        ['asyncStart', 0, 1, 2, 3, 4, 5, 5, 91, 7], ['result', 124],
    ]);
    assert.deepEqual([...timeouts.values()], [timer]);
    assert.equal(timer.delay, 40);
    assert.deepEqual([...ticks.values()], [poll]);
    state.result = [...blocker.slice(0, 5), 555];
    poll();
    assert.equal((await cast).entity, 555);
    assert.deepEqual(calls.at(-1), ['result', 124]);
    assert.equal(ticks.size + timeouts.size, 0);
});

test('async capsules fail closed on ambiguous hits, retry failure, expiry, timeout and disposal', async () => {
    for (const failure of ['multiple ignored', 'Failed to start', 'expired', 'timed out', 'disposed']) {
        const { api, calls, state, natives, ticks, timeouts } = fixture();
        natives.startShapeTestCapsule = (...args) => {
            calls.push(args);
            return calls.length === 2 && failure === 'Failed to start' ? 0 : calls.length;
        };
        natives.getShapeTestResultIncludingMaterial = id => id === 1 ? state.result : [1];
        const request = api.testCapsuleAsync([0, 0, 0], [1, 2, 3], 1, [77, 91]);
        const rejected = assert.rejects(request, new RegExp(failure));
        assert.equal(calls.length, 2);
        if (failure === 'disposed') api.dispose();
        if (failure === 'timed out') [...timeouts.values()][0].callback();
        if (failure === 'multiple ignored' || failure === 'expired') {
            natives.getShapeTestResultIncludingMaterial = () =>
                failure === 'expired' ? [0] : [...state.result.slice(0, 5), 77];
            [...ticks.values()][0]();
        }
        await rejected;
        assert.equal(calls.length, 2);
        assert.equal(ticks.size + timeouts.size, 0);
    }
});

test('raycast validation and native failures cannot masquerade as a clear ray', () => {
    const { api, calls, state, natives, player, wrapped, entities } = fixture();
    const at = [0, 0, 0];
    for (const invalid of [undefined, null, 4, [], [1, 2], [1, 2, 3, 4], { x: 1, y: 2, z: Infinity }]) {
        assert.throws(() => api.testPointToPoint(invalid, at), /coordinates|finite/);
        assert.throws(() => api.testPointToPoint(at, invalid), /coordinates|finite/);
    }
    for (const flags of [NaN, 1.5, '7', [], 0x80000000, -0x80000001]) {
        assert.throws(() => api.testPointToPoint(at, at, null, flags), /bitmask/);
    }
    assert.throws(() => api.testPointToPoint(at, at, [wrapped, 92, 0x80000000]), /handle/);
    assert.throws(() => api.testPointToPoint(at, at, { handle: 91 }), /RAGE entity/);
    assert.throws(() => api.testPointToPoint(at, at, -1), /handle/);
    player.scriptID = 0;
    assert.throws(() => api.testPointToPoint(at, at, wrapped), /streamed in/);
    player.scriptID = 91;
    player.valid = false;
    assert.throws(() => api.testPointToPoint(at, at, wrapped), /valid/);
    assert.equal(calls.length, 0, 'Invalid arguments do not start a probe');

    state.probe = 0;
    assert.throws(() => api.testPointToPoint(at, at), /Failed to start/);
    assert.equal(calls.at(-1)[0], 'start');
    state.probe = 123;
    for (const status of [0, 1]) {
        state.result[0] = status;
        assert.throws(() => api.testPointToPoint(at, at), /did not complete/);
    }
    delete natives.getShapeTestResultIncludingMaterial;
    const beforeMissing = calls.length;
    assert.throws(() => api.testPointToPoint(at, at), /getShapeTestResultIncludingMaterial.*not supported/);
    assert.equal(calls.length, beforeMissing);
    const closed = createRaycasting(natives, entities, () => { throw new Error('disposed'); });
    assert.throws(() => closed.testPointToPoint(at, at), /disposed/);
});
