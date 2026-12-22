import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEntities } from './entities.js';
import { nativeMap } from './native-map.generated.js';

function fixture(side = 'client') {
    let lists = 0;
    const entries = [];
    class Player {
        static get all() { lists++; return entries; }
        static get streamedIn() { lists++; return entries; }
        static getByID(id) { return entries.find(item => item.id === id); }
        static getByRemoteID(id) { return entries.find(item => item.remoteID === id); }
        static getByScriptID(id) { return entries.find(item => item.scriptID === id); }
        constructor(id, x, dimension = 42) {
            Object.assign(this, { id, remoteID: 100 + id, scriptID: 300 + id, valid: true, x, dimension, reads: 0 });
            entries.push(this);
        }
        get pos() { this.reads++; return { x: this.x, y: 0, z: 0 }; }
    }
    class LocalPlayer extends Player {}
    Player.local = new LocalPlayer(1, 5);
    new Player(2, -3);
    new Player(3, 3);
    new Player(4, 0, -2147483648);
    const api = createEntities({ Player, LocalPlayer }, side);
    return { api, pool: api.pools.players, entries, get lists() { return lists; } };
}

test('indexed pool lookups preserve distinct local, remote and script IDs without enumerating on misses', () => {
    const f = fixture(), pool = f.pool, one = pool.local;
    assert.equal(pool.at(1), one);
    assert.equal(pool.atRemoteId(101), one);
    assert.equal(pool.atHandle(301), one);
    assert.equal(pool.exists(1), true);
    assert.equal(pool.at(101), null);
    assert.equal(pool.atRemoteId(1), null);
    assert.equal(pool.atHandle(0), null);
    f.entries[0].valid = false;
    assert.equal(pool.atRemoteId(101), null);
    assert.equal(pool.exists(one), false);
    assert.equal(f.lists, 0);
    assert.equal(pool.streamed.length, 3);
    assert.equal(f.lists, 1);
    assert.equal(pool.length, 3);
    assert.equal(f.lists, 2);
    const server = fixture('server');
    assert.equal(server.pool.atRemoteId(1), server.pool.at(1));
    assert.equal(server.pool.atRemoteId(101), null);
    assert.equal(server.lists, 0);
});

test('closest and range use one position per candidate, stable ties, dimensions and snapshot callbacks', () => {
    const { pool, entries } = fixture();
    const ids = list => list.map(item => item.id);
    const reads = () => entries.map(item => item.reads);
    assert.deepEqual(ids(pool.getClosestInDimension(0, 42)), [2]);
    assert.deepEqual(reads(), [1, 1, 1, 0]);
    assert.deepEqual(ids(pool.getClosest(0, 3)), [4, 2, 3]);
    assert.deepEqual(reads(), [2, 2, 2, 1]);
    assert.deepEqual(pool.getClosest(0, 0), []);
    assert.deepEqual(pool.getClosestInDimension(0, 7), []);
    assert.deepEqual(ids(pool.getClosestInDimension(0, -1)), [4]);
    assert.deepEqual(ids(pool.getClosest(0, -1)), [4, 2, 3]);
    assert.deepEqual(ids(pool.getClosest(0, 20)), [4, 2, 3, 1]);
    const seen = [];
    pool.forEachInRange(0, -1, () => assert.fail('negative radius'));
    pool.forEachInRange(0, 3, 42, (item, index, list) => {
        entries[2].x = 30;
        seen.push([item.id, index, list.length]);
    });
    assert.deepEqual(seen, [[2, 0, 2], [3, 1, 2]]);
});

test('safe CLR Int64 conversion is opt-in and does not truncate application IDs', () => {
    const value = [1n, -9007199254740991n, 9007199254740992n, -9007199254740993n];
    assert.deepEqual(createEntities({}, 'client').fromHost(value), value);
    const clr = createEntities({}, 'client', { coerceSafeIntegers: true });
    assert.deepEqual(clr.fromHost(value), [1, -9007199254740991, 9007199254740992n, -9007199254740993n]);
    assert.deepEqual(clr.toHost(value), value);
});

test('vehicle helpers use generated native names, argument order and arity', () => {
    class Vehicle { valid = true; scriptID = 33; }
    const api = createEntities({ Vehicle }, 'client', { native: (...args) => args });
    const car = api.wrap(new Vehicle());
    const signatures = new Map(Object.values(nativeMap).map(([key, , params]) => [key, params.length]));
    for (const [method, key, ...args] of [
        ['getDirtLevel', 'getVehicleDirtLevel'], ['getAcceleration', 'getVehicleAcceleration'],
        ['getMaxBraking', 'getVehicleMaxBraking'], ['getMaxTraction', 'getVehicleMaxTraction'],
        ['isOnAllWheels', 'isVehicleOnAllWheels'], ['setLights', 'setVehicleLights', 2],
        ['setReduceGrip', 'setVehicleReduceGrip', true], ['setTyresCanBurst', 'setVehicleTyresCanBurst', false],
        ['startHorn', 'startVehicleHorn', 2000, 0, true], ['enableCargobobHook', 'createPickUpRopeForCargobob', 1],
        ['isAttachedToCargobob', 'isVehicleAttachedToCargobob', 44],
        ['setEngineTorqueMultiplier', 'setVehicleCheatPowerIncrease', 1.25],
    ]) {
        assert.equal(signatures.get(key), args.length + 1, key);
        assert.deepEqual(car[method](...args), [key, 33, ...args]);
    }
});
