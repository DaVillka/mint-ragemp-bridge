import assert from 'node:assert/strict';
import test from 'node:test';
import { createServerBridge } from './server.js';
import { createClientBridge } from './client.js';

function emitter() {
    const handlers = new Map();
    const key = (name, callback) => typeof name === 'function' ? ['*', name] : [name, callback];
    return {
        handlers,
        on(name, callback) {
            [name, callback] = key(name, callback);
            if (!handlers.has(name)) handlers.set(name, new Set());
            handlers.get(name).add(callback);
        },
        off(name, callback) {
            [name, callback] = key(name, callback);
            handlers.get(name)?.delete(callback);
        },
        emit(name, ...args) {
            for (const callback of [...handlers.get(name) ?? []]) callback(...args);
            for (const callback of [...handlers.get('*') ?? []]) callback(name, ...args);
        },
    };
}

// The linked hosts exercise both bridge entry points without loading MiNT or GTA.
function fixture(t) {
    const serverEvents = emitter(), networkEvents = emitter();
    const procedures = new Map(), intervals = new Map(), clients = [];
    let nextTimer = 0;
    let rejectNextDelivery = false;
    class BaseObject { valid = true; }
    class Player extends BaseObject {
        static all = [];
        constructor(id, dimension) {
            super();
            Object.assign(this, { id, dimension, pos: { x: 9000, y: 9000, z: 1000 },
                rot: { x: 0, y: 0, z: 0 }, isSpawned: false, health: 200, armour: 0,
                model: 1, currentWeapon: 0, vehicle: null, seat: 0, streamedEntities: [] });
            Player.all.push(this);
        }
        emit(name, ...args) { this.endpoint.remote.emit(name, ...structuredClone(args)); }
        async emitRpc(name, ...args) {
            return structuredClone(await this.endpoint.procedures.get(name)(...structuredClone(args)));
        }
    }
    class Vehicle extends BaseObject { static all = []; }
    const mint = {
        BaseObject, Player, Vehicle, globalDimension: -2147483648,
        on: serverEvents.on, off: serverEvents.off,
        onClient: networkEvents.on, offClient: networkEvents.off,
        onRpc: (name, callback) => procedures.set(name, callback), offRpc: name => procedures.delete(name),
        emitClient(player, name, ...args) {
            if (rejectNextDelivery) { rejectNextDelivery = false; return false; }
            player.emit(name, ...args);
            return true;
        },
        setInterval: callback => { intervals.set(++nextTimer, callback); return nextTimer; },
        clearInterval: id => intervals.delete(id),
        log() {}, logWarning() {}, logError() {},
    };
    const server = createServerBridge(mint);
    function connect(dimension = 0) {
        const local = emitter(), remote = emitter(), rpc = new Map(), ticks = new Map(), timers = new Map();
        const player = new Player(clients.length + 1, dimension);
        class ClientPlayer extends BaseObject {
            static all = [];
            static streamedIn = [];
            id = player.id + 100;
            remoteID = player.id;
            dimension = dimension;
            pos = { ...player.pos };
            rot = { x: 0, y: 0, z: 0 };
            isSpawned = false;
            health = 200;
        }
        ClientPlayer.local = new ClientPlayer();
        ClientPlayer.all.push(ClientPlayer.local);
        class WebView extends BaseObject {
            events = emitter();
            on = this.events.on;
            off = this.events.off;
            emit() {}
            destroy() { this.valid = false; }
        }
        const clientMint = {
            BaseObject, Player: ClientPlayer, Vehicle, WebView,
            on: local.on, off: local.off, onServer: remote.on, offServer: remote.off,
            onRpc: (name, callback) => rpc.set(name, callback), offRpc: name => rpc.delete(name),
            emitServer: (name, ...args) => networkEvents.emit(name, player, ...structuredClone(args)),
            emitServerUnreliable: (name, ...args) => networkEvents.emit(name, player, ...structuredClone(args)),
            emitRpc: async (name, ...args) => structuredClone(await procedures.get(name)(player, ...structuredClone(args))),
            everyTick: callback => { ticks.set(++nextTimer, callback); return nextTimer; },
            clearEveryTick: id => ticks.delete(id),
            setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer; },
            clearTimeout: id => timers.delete(id),
            toggleGameControls() {}, showCursor() {}, log() {}, logWarning() {}, logError() {},
        };
        const endpoint = { local, remote, procedures: rpc, ticks, timers, player, mint: clientMint };
        player.endpoint = endpoint;
        endpoint.mp = createClientBridge(clientMint, {});
        endpoint.ready = () => local.emit('connectionComplete');
        endpoint.changeDimension = value => {
            const previous = player.dimension;
            player.dimension = ClientPlayer.local.dimension = value;
            serverEvents.emit('playerDimensionChange', player, previous, value);
        };
        endpoint.disconnect = () => {
            player.valid = false;
            serverEvents.emit('playerDisconnect', player, 'test disconnect');
            local.emit('disconnect', 0);
        };
        clients.push(endpoint);
        serverEvents.emit('playerConnect', player);
        return endpoint;
    }
    t.after(() => {
        server.dispose();
        for (const client of clients) {
            client.mp.dispose();
            assert.equal(client.timers.size, 0);
            assert.equal(client.ticks.size, 0);
            assert.equal(client.procedures.size, 0);
            assert.ok([...client.local.handlers.values(), ...client.remote.handlers.values()]
                .every(callbacks => callbacks.size === 0));
        }
        assert.equal(intervals.size, 0);
        assert.equal(procedures.size, 0);
        assert.ok([...serverEvents.handlers.values(), ...networkEvents.handlers.values()]
            .every(callbacks => callbacks.size === 0));
    });
    return { server, connect, serverEvents, networkEvents,
        rejectNextDelivery: () => { rejectNextDelivery = true; } };
}

test('dummy lifecycle retains typed data and custom fields; mutations notify only changed keys', t => {
    const { server, connect } = fixture(t);
    const client = connect();
    const created = [], destroyed = [], changes = [], serverChanges = [];
    client.mp.events.add('dummyEntityCreated', (type, dummy) => {
        assert.equal(dummy.getVariable('health'), 10);
        dummy.localPed = { cleanup: true };
        created.push([type, dummy]);
    });
    client.mp.events.add('dummyEntityDestroyed', (type, dummy) => {
        assert.equal(dummy.valid, false);
        assert.equal(dummy.getVariable('health'), 20);
        assert.deepEqual(dummy.localPed, { cleanup: true });
        destroyed.push([type, dummy]);
    });
    client.mp.events.addDataHandler('health', (...args) => changes.push(args));
    server.events.addDataHandler('health', (...args) => serverChanges.push(args));
    client.ready();
    const input = { health: 10, config: { label: 'NPC', paths: [1, 2] } };
    const dummy = server.dummies.new(42, 0, input);
    input.config.paths.push(3);
    const remote = client.mp.dummies.atRemoteId(dummy.id);
    assert.equal(remote, client.mp.dummies.at(dummy.id));
    assert.deepEqual(created, [[42, remote]]);
    assert.equal(remote.type, 'dummy');
    assert.equal(remote.dummyType, 42);
    assert.equal(remote.remoteId, dummy.id);
    assert.equal(server.dummies.exists(dummy), true);
    assert.equal(client.mp.dummies.exists(remote.id), true);
    assert.deepEqual(Array.from(remote.getVariable('config').paths), [1, 2]);
    assert.equal(changes.length, 0, 'initial data is available before creation without artificial changes');
    dummy.setVariable('health', 15);
    dummy.setVariables({ health: 20, other: 'changed' });
    dummy.data.extra = 'value';
    assert.deepEqual(changes.map(([, value, old]) => [value, old]), [[15, 10], [20, 15]]);
    assert.ok(changes.every(([entity]) => entity === remote));
    assert.deepEqual(serverChanges.map(([, value, old]) => [value, old]), [[15, 10], [20, 15]]);
    assert.equal(remote.data.extra, 'value');
    delete dummy.data.extra;
    assert.equal(remote.hasVariable('extra'), false);
    const unchanged = dummy.getVariable('health');
    assert.throws(() => dummy.setVariables({ health: 999, invalid: () => {} }));
    assert.equal(dummy.getVariable('health'), unchanged, 'failed validation must not partially mutate data');
    assert.throws(() => dummy.setVariables({ health: 999, nested: { ['bad\0key']: true } }), /NUL/);
    assert.equal(dummy.getVariable('health'), unchanged);
    assert.throws(() => dummy.setVariables({ health: 999, nested: { ['я'.repeat(65)]: true } }), /key|128|UTF/i);
    assert.equal(dummy.getVariable('health'), unchanged, 'transport-invalid keys must fail before mutation');
    assert.throws(() => dummy.setVariables({ health: 999, tooLarge: 1n << 63n }), /bigint|64/i);
    assert.equal(dummy.getVariable('health'), unchanged);
    assert.throws(() => client.mp.dummies.new(1, 0, {}), /server|not supported/i);
    assert.throws(() => remote.setVariable('health', 0), /server|not supported|read.only/i);
    assert.throws(() => { remote.dimension = 1; }, /server|not supported|read.only/i);
    assert.throws(() => remote.destroy(), /server|not supported/i);
    const matching = [];
    client.mp.dummies.forEachByType(42, value => matching.push(value));
    assert.deepEqual(matching, [remote]);
    dummy.destroy();
    assert.deepEqual(destroyed, [[42, remote]]);
    assert.equal(server.dummies.length, 0);
    assert.equal(client.mp.dummies.length, 0);
    assert.equal(dummy.valid, false);
});

test('dummies use dimension visibility before spawn and reconcile ready, dimension and disconnect', t => {
    const { server, connect } = fixture(t);
    const zero = server.dummies.new(1, 0, { name: 'zero' });
    const other = server.dummies.new(2, 5, { name: 'five' });
    const global = server.dummies.new(3, 0xffffffff, { name: 'all' });
    const client = connect();
    const lifecycle = [];
    client.mp.events.add('dummyEntityCreated', (type, dummy) => lifecycle.push(['create', type, dummy.id]));
    client.mp.events.add('dummyEntityDestroyed', (type, dummy) => lifecycle.push(['remove', type, dummy.id]));
    assert.equal(client.mp.dummies.length, 0);
    client.ready();
    assert.deepEqual(client.mp.dummies.toArray().map(value => value.remoteId).sort(), [zero.id, global.id].sort());
    const first = client.mp.dummies.atRemoteId(zero.id);
    client.ready();
    assert.equal(lifecycle.length, 2, 'duplicate readiness does not repeat creation');
    client.changeDimension(5);
    assert.equal(first.valid, false);
    assert.deepEqual(client.mp.dummies.toArray().map(value => value.remoteId).sort(), [other.id, global.id].sort());
    zero.dimension = 5;
    assert.equal(client.mp.dummies.length, 3);
    other.dimension = 7;
    assert.equal(client.mp.dummies.length, 2);
    const late = connect(7);
    late.ready();
    assert.deepEqual(late.mp.dummies.toArray().map(value => value.remoteId).sort(), [other.id, global.id].sort());
    const visible = client.mp.dummies.toArray();
    client.disconnect();
    assert.equal(client.mp.dummies.length, 0);
    assert.ok(visible.every(value => !value.valid));
    global.setVariable('afterDisconnect', true);
    assert.equal(client.mp.dummies.length, 0);
    assert.equal(late.mp.dummies.atRemoteId(global.id).getVariable('afterDisconnect'), true);
});

test('signed global dummy dimensions remain canonical and visible across client dimensions', t => {
    const { server, connect } = fixture(t);
    const global = server.dummies.new(7, -1, { name: 'global alias' });
    const zero = connect(0), other = connect(7);
    zero.ready(); other.ready();
    assert.equal(global.dimension, 0xffffffff);
    for (const client of [zero, other]) assert.equal(client.mp.dummies.atRemoteId(global.id).dimension, 0xffffffff);
    const selected = [];
    server.dummies.forEachInDimension(-1, value => selected.push(value));
    assert.deepEqual(selected, [global]);
    global.dimension = 7;
    assert.equal(zero.mp.dummies.atRemoteId(global.id), null);
    global.dimension = -1;
    for (const client of [zero, other]) assert.equal(client.mp.dummies.atRemoteId(global.id).dimension, 0xffffffff);
    assert.throws(() => { global.dimension = -2; }, /dimensions/);
    assert.throws(() => server.dummies.new(7, -2), /dimensions/);
    assert.equal(global.dimension, 0xffffffff);
});

test('dummy references survive nested custom events and RPC in both directions', async t => {
    const { server, connect, networkEvents } = fixture(t);
    const client = connect();
    client.ready();
    const dummy = server.dummies.new(7, 0, { value: 1 });
    const remote = client.mp.dummies.atRemoteId(dummy.id);
    const player = server.players.at(client.player.id);
    let fromClient, fromServer;
    server.events.add('dummy:request', (_player, value) => { fromClient = value; });
    client.mp.events.add('dummy:response', value => { fromServer = value; });
    client.mp.events.callRemote('dummy:request', { nested: [remote] });
    assert.equal(fromClient.nested[0], dummy);
    player.call('dummy:response', [{ nested: [dummy] }]);
    assert.equal(fromServer.nested[0], remote);
    server.events.addProc('dummy:serverRpc', (_player, value) => {
        assert.equal(value.nested[0], dummy);
        return { nested: [value.nested[0]] };
    });
    client.mp.events.addProc('dummy:clientRpc', value => {
        assert.equal(value.nested[0], remote);
        return { nested: [value.nested[0]] };
    });
    assert.equal((await client.mp.events.callRemoteProc('dummy:serverRpc', { nested: [remote] })).nested[0], remote);
    assert.equal((await player.callProc('dummy:clientRpc', { nested: [dummy] })).nested[0], dummy);
    let fakeLifecycle = 0;
    client.mp.events.add('dummyEntityCreated', () => fakeLifecycle++);
    client.remote.emit('dummyEntityCreated', 7, {});
    assert.equal(fakeLifecycle, 0, 'ordinary network events cannot spoof engine dummy lifecycle');
    assert.throws(() => client.mp.events.addProc('dummyEntityCreated', () => {}), /Engine event|not supported/i);
    assert.equal(networkEvents.handlers.get('dummyEntityCreated')?.size ?? 0, 0);
    dummy.destroy();
    assert.throws(() => client.mp.events.callRemote('dummy:request', remote), /invalid|destroy|stale/i);
});

test('disposing the server bridge removes every live client dummy before closing transport', t => {
    const { server, connect } = fixture(t);
    const client = connect();
    client.ready();
    const first = server.dummies.new(8, 0, { label: 'first' });
    const second = server.dummies.new(9, 0xffffffff, { label: 'second' });
    const originals = client.mp.dummies.toArray();
    const removed = [];
    client.mp.events.add('dummyEntityDestroyed', (type, dummy) => {
        assert.equal(dummy.valid, false);
        removed.push([type, dummy.getVariable('label'), dummy]);
    });
    server.dispose();
    assert.deepEqual(removed, [[8, 'first', originals[0]], [9, 'second', originals[1]]]);
    assert.equal(client.mp.dummies.length, 0);
    assert.equal(server.dummies.length, 0);
    assert.ok([first, second, ...originals].every(dummy => !dummy.valid));
    assert.throws(() => server.dummies.new(1), /disposed|stopped/i);
    server.dispose();
    assert.equal(removed.length, 2);
});

test('a rejected dummy snapshot is retried on readiness without caching a missing client entity', t => {
    const { server, connect, rejectNextDelivery } = fixture(t);
    const dummy = server.dummies.new(10, 0, { label: 'pending' });
    const client = connect();
    const created = [];
    let ready = 0;
    client.mp.events.add('dummyEntityCreated', (_type, value) => created.push(value));
    client.mp.events.add('playerReady', () => ready++);
    rejectNextDelivery();
    assert.throws(() => client.ready(), /failed to send dummy/i);
    assert.equal(client.mp.dummies.length, 0);
    assert.equal(ready, 0);
    client.ready();
    const remote = client.mp.dummies.atRemoteId(dummy.id);
    assert.deepEqual(created, [remote]);
    assert.equal(remote.getVariable('label'), 'pending');
    assert.equal(ready, 1);
    client.ready();
    assert.deepEqual(created, [remote]);
    assert.equal(ready, 1);
});

test('client disposal runs dummy cleanup while its bridge is usable and preserves other clients', t => {
    const { server, connect } = fixture(t);
    const client = connect(), observer = connect();
    client.ready();
    observer.ready();
    const dummy = server.dummies.new(11, 0, { label: 'retained' });
    const remote = client.mp.dummies.atRemoteId(dummy.id);
    let cleaned;
    server.events.add('dummy:cleanup', (_player, value) => { cleaned = value; });
    client.mp.events.add('dummyEntityDestroyed', (type, value) => {
        assert.equal(type, 11);
        assert.equal(value, remote);
        assert.equal(value.valid, false);
        client.mp.events.callRemote('dummy:cleanup', value.getVariable('label'));
    });
    client.mp.dispose();
    assert.equal(cleaned, 'retained');
    assert.equal(client.mp.dummies.length, 0);
    assert.equal(remote.valid, false);
    assert.equal(dummy.valid, true);
    assert.equal(observer.mp.dummies.atRemoteId(dummy.id).valid, true);
    dummy.setVariable('label', 'updated');
    assert.equal(observer.mp.dummies.atRemoteId(dummy.id).getVariable('label'), 'updated');
});
