import assert from 'node:assert/strict';
import test from 'node:test';
import { createServerBridge } from './server.js';

test('RPC cancellation is scoped to a connection and clears on disconnect or stop', async t => {
    const host = makeHost(), a = new host.mint.Player(1), b = new host.mint.Player(2);
    const mp = createServerBridge(host.mint);
    t.after(() => mp.dispose());
    const calls = [];
    a.emitRpc = b.emitRpc = () => new Promise(resolve => calls.push(resolve));
    const first = mp.players.at(1), second = mp.players.at(2);
    const one = assert.rejects(first.callProc('echo'), { name: 'AbortError' });
    const two = second.callProc('echo');
    first.cancelPendingRpc('echo');
    assert.equal(first.hasPendingRpc(), false);
    assert.equal(second.hasPendingRpc('echo'), true);
    calls[0](1);
    calls[1](2);
    await one;
    assert.equal(await two, 2);
    const left = assert.rejects(first.callProc('late'), /disconnect/);
    const stopped = assert.rejects(second.callProc('late'), /resource stop/);
    a.valid = false;
    host.emit('playerDisconnect', a, 'test');
    await left;
    assert.equal(second.hasPendingRpc(), true);
    await assert.rejects(first.callProc('invalid'), /disconnected/);
    mp.dispose();
    await stopped;
});

function makeHost() {
    const events = new Map(), remote = new Map(), rpc = new Map(), sent = [], unreliable = [], timers = new Map();
    let nextTimer = 0;
    const add = (map, name, handler) => map.set(name, [...(map.get(name) ?? []), handler]);
    const remove = (map, name, handler) => {
        const rest = (map.get(name) ?? []).filter(callback => callback !== handler);
        if (rest.length) map.set(name, rest);
        else map.delete(name);
    };
    class BaseObject {
        constructor(id) {
            this.id = id;
            this.valid = true;
            this.pos = { x: 1, y: 2, z: 3 };
            this.rot = { x: 0, y: 0, z: 0 };
            this.dimension = 0;
            this.synced = new Map();
        }
        getSyncedMeta(key) { if (!this.valid) throw new Error('Metadata is gone'); return this.synced.get(key); }
        setSyncedMeta(key, value) { this.synced.set(key, value); }
    }
    class Player extends BaseObject {
        static all = [];
        static getByID(id) { return Player.all.find(player => player.id === id && player.valid) ?? null; }
        constructor(id) {
            super(id);
            this.health = 100;
            this.model = 10;
            this.maxHealth = 100;
            this.armour = 0;
            this.currentWeapon = 0;
            this.vehicle = null;
            this.seat = 0;
            this.streamedEntities = [];
            Player.all.push(this);
        }
        get name() {
            if (!this.valid) throw new Error('Native player is stale');
            return 'test player';
        }
        get ip() {
            if (!this.valid) throw new Error('Native player IP is stale');
            return '127.0.0.1';
        }
        emit(name, ...args) { sent.push([this, name, ...args]); }
        isEntityInStreamRange(entity) { return this.streamedEntities.some(entry => entry.entity === entity); }
        async emitRpc(name, ...args) { sent.push([this, name, ...args]); return args[0]; }
        setWeather(value) { this.weather = value; }
    }
    class Vehicle extends BaseObject {
        static all = [];
        model = 10;
        bodyHealth = 1000;
        engineHealth = 1000;
    }
    class Pickup extends BaseObject { static all = []; }
    class Colshape extends BaseObject { static all = []; }
    class Checkpoint extends Colshape { static all = []; }
    class VoiceChannel {
        static all = new Set();
        valid = true;
        players = new Set();
        muted = new Set();
        constructor() { VoiceChannel.all.add(this); }
        addPlayer(player) { this.players.add(player); }
        mutePlayer(player) { this.muted.add(player); }
        removePlayer(player) { this.players.delete(player); this.muted.delete(player); }
        destroy() { this.valid = false; VoiceChannel.all.delete(this); }
    }
    const mint = {
        BaseObject, Player, Vehicle, Pickup, Colshape, Checkpoint, VoiceChannel,
        AttachmentKind: { GenericPhysical: 0, TrailerHitch: 1, TowArm: 2, CargobobHook: 3, CargobobMagnet: 4 },
        on: (name, handler) => add(events, name, handler),
        off: (name, handler) => remove(events, name, handler),
        onClient: (name, handler) => add(remote, name, handler),
        offClient: (name, handler) => remove(remote, name, handler),
        onRpc: (name, handler) => rpc.set(name, handler),
        offRpc(name, handler) { if (rpc.get(name) === handler) rpc.delete(name); },
        emitClientUnreliable(player, name, ...args) { unreliable.push([player, name, ...args]); return true; },
        setInterval(callback, milliseconds) {
            const id = ++nextTimer;
            timers.set(id, { callback, milliseconds });
            return id;
        },
        clearInterval(id) { timers.delete(id); },
        hash: value => value === 'adder' ? 0xb779a091 : 0,
        getServerConfig: () => ({ name: 'MiNT', players: 128, port: 7788, host: '127.0.0.1' }),
        log() {}, logWarning() {}, logError() {},
    };
    return {
        mint, events, remote, rpc, sent, unreliable, timers,
        emit(name, ...args) { for (const fn of [...(events.get(name) ?? [])]) fn(...args); },
        receive(name, ...args) { for (const fn of [...(remote.get(name) ?? [])]) fn(...args); },
        tick() { for (const { callback } of [...timers.values()]) callback(); },
    };
}

test('spawn applies only its own vitals before playerSpawn and never over a disconnect snapshot', t => {
    const host = makeHost(), native = new host.mint.Player(1);
    const mp = createServerBridge(host.mint);
    t.after(() => mp.dispose());
    const player = mp.players.at(1);
    native.despawn = () => {};
    native.spawn = () => {};
    const seen = [];
    mp.events.add('playerSpawn', p => seen.push([p.health, p.maxHealth, p.armour, native.health]));
    player.spawn(native.pos);
    player.health = 50;
    player.health = 10;
    player.maxHealth = 175;
    player.armour = 30;
    assert.throws(() => { player.health = -1; }, /Health/);
    assert.throws(() => { player.armour = 1001; }, /armour/);
    assert.deepEqual([native.health, native.maxHealth, native.armour], [100, 100, 0]);
    assert.deepEqual([player.health, player.maxHealth, player.armour], [10, 175, 30]);
    host.emit('playerSpawn', native);
    assert.deepEqual(seen, [[10, 175, 30, 10]]);
    player.health = 65;
    assert.equal(native.health, 65);
    player.spawn(native.pos);
    player.health = 0;
    player.armour = 50;
    player.spawn(native.pos);
    player.armour = 0;
    host.emit('playerSpawn', native);
    assert.deepEqual(seen.at(-1), [65, 175, 0, 65]);
    native.spawn = () => { throw new Error('rejected'); };
    assert.throws(() => player.spawn(native.pos), /rejected/);
    player.health = 80;
    assert.equal(native.health, 80);
    native.spawn = () => {};
    player.spawn(native.pos);
    player.health = 5;
    native.valid = false;
    let healthOnQuit;
    mp.events.add('playerQuit', p => { healthOnQuit = p.health; });
    host.emit('playerDisconnect', native, 'left', { health: 40, name: 'saved' });
    assert.equal(healthOnQuit, 40);
});

test('remote policy separates local dispatch, authorized events and RPC across ready and disconnect', async t => {
    const host = makeHost(), player = new host.mint.Player(1);
    const policy = {
        events: ['login', 'purchase'], procedures: ['balance'],
        authorize: (source, name, kind) => name === 'login' || (source.authenticated && (kind === 'event' || name === 'balance')),
    };
    const mp = createServerBridge(host.mint, { remote: policy });
    t.after(() => mp.dispose());
    const received = [];
    policy.events.push('internal');
    mp.events.add({
        internal: () => received.push('internal'),
        login: source => { source.authenticated = true; received.push('login'); },
        purchase: () => received.push('purchase'),
    });
    assert.equal(host.remote.has('internal'), false);
    mp.events.call('internal');
    assert.throws(() => mp.events.addProc('login', () => 1), /remote policy/);
    mp.events.addProc('balance', () => 100);
    const query = host.rpc.get('balance');
    host.emit('playerConnect', player);
    host.receive('login', player);
    await assert.rejects(query(player), /denied/);
    host.receive('mint:ragemp:ready', player);
    host.receive('purchase', player);
    await assert.rejects(query(player), /denied/);
    assert.deepEqual(received, ['internal']);
    host.receive('login', player);
    host.receive('purchase', player);
    assert.equal(await query(player), 100);
    host.emit('playerDisconnect', player, 'left');
    host.receive('purchase', player);
    await assert.rejects(query(player), /denied/);
    assert.deepEqual(received, ['internal', 'login', 'purchase']);
    mp.dispose();
    assert.equal(host.rpc.size, 0);
    assert.throws(() => createServerBridge(host.mint, { remote: { events: ['playerJoin'] } }), /Built-in/);
    assert.throws(() => createServerBridge(host.mint, { remote: { events: 'login' } }), /array/);
});

test('server Player prototype supports Dednet weapon extensions registered before players join', t => {
    const host = makeHost(), { mint } = host;
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    mp.Player.prototype.giveWeaponComponent = function (weapon, component) {
        (this.__weaponComponents[weapon] ??= new Set()).add(component);
        this.setVariable('currentWeaponComponents', `${weapon}.${[...this.__weaponComponents[weapon]].join('|')}`);
    };
    mp.Player.prototype.getWeaponComponents = function (weapon) {
        return [...(this.__weaponComponents[weapon] ?? [])];
    };
    mp.events.add('playerJoin', player => { player.__weaponComponents = {}; });
    const first = new mint.Player(1), second = new mint.Player(2);
    host.emit('playerConnect', first);
    host.emit('playerConnect', second);
    const a = mp.players.at(1), b = mp.players.at(2);
    assert.ok(a instanceof mp.Player);
    assert.ok(b instanceof mp.Player);
    a.giveWeaponComponent(123, 456);
    b.giveWeaponComponent(123, 789);
    assert.deepEqual(a.getWeaponComponents(123), [456]);
    assert.deepEqual(b.getWeaponComponents(123), [789]);
    assert.equal(first.synced.get('currentWeaponComponents'), '123.456');
    assert.equal(second.synced.get('currentWeaponComponents'), '123.789');
    assert.equal(mint.Player.prototype.getWeaponComponents, undefined);
    assert.throws(() => new mp.Player(), /created by MiNT/);
});

test('server config supplies the effective streaming distance for range calls', t => {
    const { mint, sent } = makeHost();
    let streamingDistance = 750;
    mint.getServerConfig = () => ({ streamingDistance });
    const near = new mint.Player(1), far = new mint.Player(2);
    near.pos = { x: 700, y: 0, z: 0 };
    far.pos = { x: 900, y: 0, z: 0 };
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const position = new mp.Vector3(0, 0, 0);
    assert.equal(mp.config['stream-distance'], 750);
    mp.players.callInRange(position, mp.config['stream-distance'], 'range', []);
    assert.deepEqual(sent, [[near, 'range']]);
    sent.length = 0;
    streamingDistance = 1000;
    mp.players.callInRange(position, mp.config['stream-distance'], 'updated-range', []);
    assert.deepEqual(sent, [[near, 'updated-range'], [far, 'updated-range']]);
    assert.throws(() => { mp.config['stream-distance'] = 400; }, TypeError);
});

test('server unreliable and streamed calls preserve transport and asymmetric visibility', t => {
    const host = makeHost(), { mint, sent, unreliable } = host;
    const first = new mint.Player(1), second = new mint.Player(2), third = new mint.Player(3);
    const vehicle = new mint.Vehicle(4);
    mint.Vehicle.all.push(vehicle);
    first.streamedEntities = [{ entity: second }];
    second.streamedEntities = [{ entity: third }, { entity: vehicle }];
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const a = mp.players.at(1), b = mp.players.at(2), c = mp.players.at(3), car = mp.vehicles.at(4);
    assert.deepEqual(a.streamedPlayers, [b]);
    assert.deepEqual(car.streamedPlayers, [b]);
    assert.equal(a.isStreamedFor(b), false);
    assert.equal(b.isStreamedFor(a), true);
    assert.equal(car.isStreamedFor(b), true);
    assert.equal(car.isStreamedFor(a), false);
    assert.throws(() => car.isStreamedFor({ id: b.id }), /player from this bridge/);
    a.callToStreamed(false, 'visible', [car]);
    assert.deepEqual(sent, [[second, 'visible', vehicle]]);
    a.callToStreamedUnreliable(true, 'transient', [{ vehicle: car }]);
    assert.deepEqual(unreliable.map(([recipient, name, value]) => [recipient, name, value.vehicle]),
        [[second, 'transient', vehicle], [first, 'transient', vehicle]]);
    assert.equal(sent.length, 1, 'Unreliable calls must not fall back to reliable delivery');
    assert.equal(a.callUnreliable('direct', [c]), true);
    assert.deepEqual(unreliable.at(-1), [first, 'direct', third]);
    mp.players.callUnreliable([b, c], 'selected', [a]);
    assert.deepEqual(unreliable.slice(-2), [[second, 'selected', first], [third, 'selected', first]]);
    mp.players.callUnreliable('everyone', [car]);
    assert.deepEqual(unreliable.slice(-3), [[first, 'everyone', vehicle], [second, 'everyone', vehicle], [third, 'everyone', vehicle]]);
    const before = unreliable.length;
    for (const name of ['mint:ragemp:ready', 'playerJoin']) {
        assert.throws(() => a.callUnreliable(name), /reserved|Built-in/);
        assert.throws(() => c.callToStreamedUnreliable(false, name), /reserved|Built-in/);
        assert.throws(() => mp.players.callUnreliable([], name), /reserved|Built-in/);
    }
    assert.throws(() => a.callToStreamedUnreliable(1, 'invalid'), /boolean/);
    assert.throws(() => a.callUnreliable('invalid', {}), /array/);
    assert.throws(() => mp.players.callUnreliable([a, {}], 'invalid'), /recipients/);
    first.valid = false;
    assert.throws(() => a.callUnreliable('disconnected'), /disconnected/);
    assert.throws(() => a.callToStreamed(false, 'disconnected'), /destroyed/);
    assert.equal(unreliable.length, before);
    mp.dispose();
    assert.throws(() => mp.players.callUnreliable([], 'stopped'), /disposed/);
});

test('server bridge reports returned async event failures with event names and stacks', async t => {
    const host = makeHost(), errors = [];
    host.mint.logError = text => errors.push(text);
    const mp = createServerBridge(host.mint);
    t.after(() => mp.dispose());
    const player = new host.mint.Player(1);
    const failure = new Error('server async failure');
    mp.events.add('async:remote', async () => { await Promise.resolve(); throw failure; });
    mp.events.addLocal('async:local', async () => { throw failure; });
    mp.events.addDataHandler('async:data', async () => { throw failure; });
    host.receive('async:remote', player);
    assert.equal(mp.events.callLocal('async:local'), undefined);
    host.emit('syncedMetaChange', player, 'async:data', 1, 0);
    await new Promise(resolve => setImmediate(resolve));
    for (const name of ['async:remote', 'async:local', 'async:data']) {
        assert.equal(errors.filter(text => text === `RAGE async event '${name}': ${failure.stack}`).length, 1);
    }
});

test('server data handlers receive stream changes and removals with entity conversion', t => {
    const host = makeHost(), player = new host.mint.Player(1), other = new host.mint.Player(2);
    const mp = createServerBridge(host.mint), calls = [];
    t.after(() => mp.dispose());
    const handler = (...args) => calls.push(args);
    mp.events.addDataHandler('streamed', handler);
    host.emit('streamSyncedMetaChange', player, 'streamed', other, false);
    host.emit('streamSyncedMetaChange', player, 'streamed', undefined, other);
    assert.deepEqual(calls, [
        [mp.players.at(1), mp.players.at(2), false],
        [mp.players.at(1), undefined, mp.players.at(2)],
    ]);
    mp.events.removeDataHandler('streamed', handler);
    host.emit('streamSyncedMetaChange', player, 'streamed', true, undefined);
    assert.equal(calls.length, 2);
});

test('server bridge uses MiNT transport, isolates built-ins and removes all subscriptions', async t => {
    let now = 1000;
    t.mock.method(performance, 'now', () => now);
    const host = makeHost();
    const { mint, remote, rpc, sent } = host;
    const first = new mint.Player(1);
    const vehicle = new mint.Vehicle(2);
    mint.Vehicle.all.push(vehicle);
    const mp = createServerBridge(mint);
    const player = mp.players.at(1);
    const wrappedVehicle = mp.vehicles.at(2);
    assert.equal(mp.config.name, 'MiNT');
    assert.equal(mp.config.maxplayers, 128);
    assert.equal(mp.joaat('adder'), 0xb779a091);

    const joins = [];
    mp.events.add({ playerJoin: value => joins.push(value), playerReady: value => joins.push(value) });
    host.emit('playerConnect', first);
    host.receive('mint:ragemp:ready', first);
    host.receive('mint:ragemp:ready', first);
    assert.deepEqual(joins, [player, player]);
    assert.equal(sent.filter(([, name]) => name === 'mint:ragemp:ready').length, 2);
    assert.equal(remote.has('playerJoin'), false);
    assert.equal(remote.has('playerReady'), false);

    const custom = [];
    const handler = (...args) => custom.push(args);
    mp.events.add('inventory:test', handler);
    host.receive('inventory:test', first, { vehicle });
    assert.equal(custom[0][0], player);
    assert.equal(custom[0][1].vehicle, wrappedVehicle);
    mp.events.call('inventory:test', 'local');
    assert.deepEqual(custom[1], ['local']);
    mp.events.remove('inventory:test', handler);
    assert.equal(remote.has('inventory:test'), false);
    mp.events.addLocal('private:test', handler);
    host.receive('private:test', first, 7);
    assert.equal(custom.length, 2);
    mp.events.callLocal('private:test', 7);
    assert.deepEqual(custom[2], [7]);

    for (const name of ['mint:ragemp:invoke', 'mint:ragemp:ready']) {
        assert.throws(() => mp.events.add(name, handler), /reserved/);
        assert.throws(() => mp.events.addProc(name, handler), /reserved/);
        assert.throws(() => player.call(name), /reserved/);
    }
    assert.throws(() => mp.events.addProc('playerDeath', handler), /Built-in/);
    assert.throws(() => player.call('playerDeath'), /Built-in/);
    assert.throws(() => mp.events.add('a'.repeat(129), handler), /128/);

    let death;
    mp.events.add('playerDeath', (...args) => { death = args; });
    host.receive('playerDeath', first, 99, vehicle);
    assert.equal(death, undefined);
    host.emit('playerDeath', first, vehicle, 99);
    assert.deepEqual(death, [player, 99, wrappedVehicle]);
    let seat;
    mp.events.add('playerEnterVehicle', (_player, _vehicle, value) => { seat = value; });
    host.emit('playerEnteredVehicle', first, vehicle, 1);
    assert.equal(seat, 0);
    let checkpointEntered = 0;
    const checkpoint = new mint.Checkpoint(3);
    mp.events.add('playerEnterCheckpoint', (source, target) => {
        assert.equal(source, player);
        assert.equal(target.type, 'checkpoint');
        checkpointEntered++;
    });
    host.emit('entityEnterColshape', checkpoint, vehicle);
    host.emit('entityEnterColshape', checkpoint, first);
    assert.equal(checkpointEntered, 1);
    let collected;
    const pickup = new mint.Pickup(5);
    mp.events.add('playerPickup', (...args) => { collected = args; });
    host.receive('playerPickup', first, pickup);
    assert.equal(collected, undefined);
    host.emit('playerPickup', first, pickup);
    assert.equal(collected[0], player);
    assert.equal(collected[1].type, 'pickup');
    assert.equal(remote.has('playerPickup'), false);
    const migrations = [];
    host.mint.logWarning = warning => migrations.push(warning);
    mp.events.add('playerEnterPickup', handler);
    assert.throws(() => mp.events.add('playerWeaponShot', handler), /not supported/);
    mp.events.addLocal('playerEnterPickup', handler);
    assert.equal(migrations.length, 1);
    assert.match(migrations[0], /playerEnterPickup.*skipped.*playerPickup/);
    assert.throws(() => mp.events.add({ firstEvent: handler, secondEvent: null }), /function/);
    assert.equal(remote.has('firstEvent'), false);
    assert.deepEqual(mp.events.getAllOf('firstEvent'), []);
    assert.throws(() => player.call('playerWeaponShot'), /not supported/);
    assert.equal(remote.has('playerWeaponShot'), false);
    const unsupportedNames = [
        ...['playerEnterPickup', 'playerWeaponShot'].map(name => [name, /not supported/]),
        ...['incomingDamage', 'outgoingDamage', 'meleeActionDamage']
            .map(name => [name, /not supported.*weaponDamage/]),
        ['explosion', /explosion.*not supported.*MiNT server explosion.*mint-server\.on/],
        ['projectile', /projectile.*not supported.*MiNT server startProjectile.*mint-server\.on/],
        ['uncaughtException', /uncaughtException.*not supported.*resourceError.*mint-client\.on.*mint-server\.on/],
        ['unhandledRejection', /unhandledRejection.*not supported.*\.catch\(\).*try\/catch.*await/],
        ['playerRuleTriggered', /not supported.*server validation.*custom events/],
        ['replayEditorRequest', /not supported.*replay editor.*remove this integration/],
        ...['pauseMenuItemSelect', 'pauseMenuItemChange'].map(name => [name, /not supported.*WebView.*events/]),
        ...['dummyEntityCreated', 'dummyEntityDestroyed']
            .map(name => [name, /not supported.*mp\.events\.add.*client scripts.*custom event/]),
        ...['playerCreateWaypoint', 'playerReachWaypoint']
            .map(name => [name, /not supported.*mp\.events\.add.*client scripts.*custom remote event/]),
    ];
    const sentBeforeUnsupported = sent.length;
    for (const [name, error] of unsupportedNames) {
        if (name !== 'playerEnterPickup') {
            assert.throws(() => mp.events.add(name, handler), error);
            assert.throws(() => mp.events.add({ [name]: handler }), error);
            assert.throws(() => mp.events.addLocal(name, handler), error);
        }
        assert.throws(() => mp.events.call(name), error);
        assert.throws(() => mp.events.callLocal(name), error);
        assert.throws(() => player.call(name), error);
        assert.throws(() => mp.events.addProc(name, handler), error);
        await assert.rejects(player.callProc(name), error);
        assert.equal(remote.has(name), false);
        assert.equal(rpc.has(name), false);
        assert.deepEqual(mp.events.getAllOf(name), []);
    }
    assert.equal(sent.length, sentBeforeUnsupported, 'unsupported events and RPC never reach the transport');

    player.call('server:update', [{ vehicle: wrappedVehicle }]);
    assert.equal(sent.at(-1)[2].vehicle, vehicle);
    assert.throws(() => player.call('server:update', [undefined]), /Unsupported bridge value/);
    await assert.rejects(player.callProc('client:echo', undefined), /Unsupported bridge value/);
    player.invoke('0x963D27A58DF860AC', 123);
    assert.deepEqual(sent.at(-1), [first, 'mint:ragemp:invoke', '0x963D27A58DF860AC', 123]);
    assert.throws(() => player.invoke(Number.MAX_SAFE_INTEGER + 1), /precision/);
    assert.equal(await player.callProc('client:echo', wrappedVehicle), wrappedVehicle);
    mp.events.addProc('server:echo', async (source, value) => {
        assert.equal(source, player);
        assert.equal(value.vehicle, wrappedVehicle);
        return value;
    });
    assert.equal((await rpc.get('server:echo')(first, { vehicle })).vehicle, vehicle);
    mp.events.addProc('server:echo', () => undefined);
    assert.equal(await rpc.get('server:echo')(first), undefined);
    mp.events.removeProc('server:echo');
    assert.equal(rpc.has('server:echo'), false);

    let command;
    mp.events.addCommand('test', (...args) => { command = args; });
    host.receive('mint:ragemp:command', first, '/test one  two');
    assert.deepEqual(command, [player, 'one two', 'one', 'two']);
    host.receive('mint:ragemp:command', first, { toString() { throw new Error('must not coerce'); } });
    let chat;
    mp.events.add('playerChat', (...args) => { chat = args; });
    host.receive('playerChat', first, 'forged');
    assert.equal(chat, undefined);
    now += 250;
    host.receive('mint:ragemp:chat', first, 'hello');
    assert.deepEqual(chat, [player, 'hello']);
    host.receive('mint:ragemp:chat', first, 'x'.repeat(257));
    assert.deepEqual(chat, [player, 'hello']);
    let data;
    mp.events.addDataHandler('vehicle', (...args) => { data = args; });
    host.emit('syncedMetaChange', first, 'vehicle', vehicle, null);
    assert.deepEqual(data, [player, wrappedVehicle, null]);
    for (const [key] of unsupportedNames) {
        mp.events.addDataHandler(key, (...args) => { data = args; });
        host.emit('syncedMetaChange', first, key, true, false);
        assert.deepEqual(data, [player, true, false], `${key} remains a valid metadata key`);
    }

    mp.world.weather = 'rain';
    assert.deepEqual(sent.at(-1), [first, 'mint:ragemp:world', 'weather', 'RAIN', 0]);
    const second = new mint.Player(4);
    host.emit('playerConnect', second);
    host.receive('mint:ragemp:ready', second);
    assert.deepEqual(sent.at(-2), [second, 'mint:ragemp:world', 'weather', 'RAIN', 0]);
    assert.throws(() => { mp.world.weather = 'not weather'; }, /Unknown/);
    mp.world.time.set(9, 15, 30);
    assert.deepEqual(sent.at(-1), [second, 'mint:ragemp:world', 'time', 9, 15, 30]);
    mp.world.trafficLights.locked = true;
    assert.equal(mp.world.trafficLights.locked, undefined);
    assert.match(migrations.at(-1), /trafficLights\.locked.*skipped/);
    const secondWrapped = mp.players.at(second.id);
    player.enableVoiceTo(secondWrapped);
    assert.deepEqual(player.voiceListeners, [secondWrapped]);
    assert.equal(mint.VoiceChannel.all.size, 2);

    let quit;
    player.accountId = 123;
    mp.events.add('playerQuit', (...args) => { quit = args; });
    first.valid = false;
    host.emit('playerDisconnect', first, 'reason', {
        id: 1, name: 'last known name', position: { x: 4, y: 5, z: 6 }, health: 75,
    });
    await Promise.resolve();
    assert.deepEqual(quit, [player, 'disconnect', 'reason']);
    assert.equal(player.valid, false);
    assert.equal(player.name, 'last known name');
    assert.equal(player.position.x, 4);
    assert.equal(player.health, 75);
    assert.equal(player.accountId, 123);
    assert.deepEqual(player.voiceListeners, []);
    assert.equal(mint.VoiceChannel.all.size, 1, 'disconnect keeps empty routing guard until resource disposal');

    mp.events.add('cleanup:test', handler);
    mp.events.addProc('cleanup:rpc', handler);
    mp.events.add('serverShutdown', () => { throw new Error('shutdown handler failed'); });
    assert.throws(() => host.emit('resourceStop'), /shutdown handler failed/);
    assert.equal(host.events.size, 0);
    assert.equal(remote.size, 0);
    assert.equal(rpc.size, 0);
    assert.equal(mint.VoiceChannel.all.size, 0);
    assert.throws(() => mp.events.add('after:dispose', handler), /disposed/);
    mp.dispose();
});

test('player.notify addresses one player over the reserved feed channel', t => {
    const { mint, sent } = makeHost();
    const first = new mint.Player(1);
    new mint.Player(2);
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const player = mp.players.at(1);
    assert.equal(player.notify('~g~Готово'), undefined);
    assert.deepEqual(sent.splice(0), [[first, 'mint:ragemp:notify', '~g~Готово']]);
    assert.throws(() => player.call('mint:ragemp:notify', ['other']), /reserved/);
    for (const invalid of [null, 1, 'a\0b', 'я'.repeat(2049)]) {
        assert.throws(() => player.notify(invalid), /Notification/);
    }
    first.valid = false;
    assert.throws(() => player.notify('late'), /disconnected/);
    assert.equal(sent.length, 0);
});

test('chat output targets players and input obeys gamemode ownership, limits and shared command throttling', t => {
    let now = 1000;
    t.mock.method(performance, 'now', () => now);
    const host = makeHost();
    const { mint, sent } = host;
    const first = new mint.Player(1);
    const second = new mint.Player(2);
    const stale = new mint.Player(3);
    stale.valid = false;
    const mp = createServerBridge(mint);
    const player = mp.players.at(1);
    const messageEvent = 'mint:ragemp:chat:message';
    assert.equal(player.outputChatBox('!{#00ff00}<b>literal text</b>'), undefined);
    assert.deepEqual(sent.pop(), [first, messageEvent, '!{#00ff00}<b>literal text</b>']);
    assert.equal(mp.players.broadcast('hello everyone'), undefined);
    assert.deepEqual(sent.splice(0), [[first, messageEvent, 'hello everyone'], [second, messageEvent, 'hello everyone']]);
    for (const value of [null, 123, {}, 'bad\0text']) {
        assert.throws(() => player.outputChatBox(value), /Chat message/);
        assert.throws(() => mp.players.broadcast(value), /Chat message/);
    }
    const receive = (source, text, channel = 'chat') => host.receive('mint:ragemp:' + channel, source, text);
    for (const value of [null, 123, { toString() { throw new Error('must not coerce'); } }, '', '   ', 'x'.repeat(257), 'bad\0text']) {
        receive(first, value);
    }
    receive(stale, 'stale');
    receive({ valid: true }, 'forged');
    assert.deepEqual(sent, []);
    receive(first, '  ordinary chat  ');
    assert.deepEqual(sent.splice(0), [
        [first, messageEvent, 'test player: ordinary chat'], [second, messageEvent, 'test player: ordinary chat'],
    ]);
    const commands = [];
    const commandEvents = [];
    mp.events.add('playerCommand', (...args) => commandEvents.push(args));
    mp.events.addCommand('hello', (...args) => commands.push(args));
    receive(first, 'hello too soon', 'command');
    assert.equal(commands.length, 0, 'chat and commands consume the same player rate budget');
    receive(second, 'hello independent player', 'command');
    assert.deepEqual(commands.pop(), [mp.players.at(2), 'independent player', 'independent', 'player']);
    now += 250;
    receive(first, '/hello one  two');
    assert.deepEqual(commands.pop(), [player, 'one two', 'one', 'two']);
    assert.deepEqual(commandEvents.at(-1), [player, 'hello one  two']);
    assert.deepEqual(sent, [], 'slash commands do not echo as chat');
    now += 250;
    const handled = [];
    const handler = (...args) => handled.push(args);
    mp.events.add('playerChat', handler);
    receive(first, 'handled by project');
    assert.deepEqual(handled, [[player, 'handled by project']]);
    assert.deepEqual(sent, [], 'a project handler owns distribution without needing return false');
    now += 250;
    for (const literal of [null, 1, 'true', {}, []]) {
        host.receive('mint:ragemp:chat', first, '/hello invalid flag', literal);
    }
    assert.equal(handled.length, 1);
    const commandCount = commandEvents.length;
    host.receive('mint:ragemp:chat', first, ' /hello literal text ', true);
    assert.deepEqual(handled.at(-1), [player, '/hello literal text']);
    assert.equal(commandEvents.length, commandCount, 'explicit CEF chat does not execute slash commands');
    receive(first, 'hello throttled', 'command');
    assert.equal(commandEvents.length, commandCount, 'CEF chat shares the command rate budget');
    mp.events.remove('playerChat', handler);
    now += 250;
    player.name = 'Character Name';
    receive(first, 'x'.repeat(256));
    assert.equal(sent.length, 2, 'maximum-length input is accepted');
    assert.equal(sent[0][2], `Character Name: ${'x'.repeat(256)}`, 'Default chat uses the bridge alias');
    assert.equal(first.name, 'test player');
    sent.length = 0;
    host.emit('playerDisconnect', first, 'closed', { name: 'test player' });
    receive(first, 'fresh connection budget');
    assert.equal(sent.filter(([, name]) => name === messageEvent).length, 2,
        'disconnect clears per-player flood state independently of the wrapper identity');
    mp.dispose();
    assert.equal(host.remote.size, 0);
    assert.throws(() => player.outputChatBox('after stop'), /disposed/);
    assert.throws(() => mp.players.broadcast('after stop'), /disposed/);
});

test('damage and vehicle death notifications use host events without polling or accepting client spoofing', async t => {
    const host = makeHost();
    const { mint } = host;
    const victim = new mint.Player(1);
    const attacker = new mint.Player(2);
    const vehicle = new mint.Vehicle(3);
    mint.Vehicle.all.push(vehicle);
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const player = mp.players.at(1);
    const car = mp.vehicles.at(3);
    const seen = [];
    mp.events.add('playerDamage', () => false);
    for (const name of ['playerDamage', 'vehicleDamage', 'vehicleDeath']) {
        mp.events.add(name, (...args) => seen.push([name, ...args]));
        assert.equal(host.remote.has(name), false);
        assert.throws(() => player.call(name), /Built-in/);
        assert.throws(() => mp.events.addProc(name, () => {}), /Built-in/);
        await assert.rejects(player.callProc(name), /Built-in/);
        host.receive(name, attacker, victim, 100, 100);
    }
    assert.equal(host.timers.size, 0, 'damage subscriptions do not start a health observer');
    host.emit('weaponDamage', attacker, victim, 123, 100, { x: 0, y: 0, z: 0 }, 20, attacker);
    victim.health -= 25;
    vehicle.bodyHealth -= 25;
    vehicle.engineHealth -= 10;
    host.tick();
    assert.deepEqual(seen, [], 'hit proposals and direct health writes are not actual damage notifications');
    assert.equal(host.events.get('playerDamage')[0](victim, attacker, 7.5, 18, 123), undefined,
        'post-damage handlers cannot return a cancellation to MiNT');
    host.emit('playerDamage', victim, null, 0, 5, 0);
    host.emit('vehicleDamage', vehicle, attacker, 12.25, 900, 3.5, 50, 123);
    host.emit('vehicleDamage', vehicle, null, 0, 0, 8, 0, 0);
    host.emit('vehicleDamage', vehicle, attacker, 2, 0, 0, 0, 123);
    host.emit('vehicleDamage', vehicle, attacker, 0, 900, 0, 50, 123);
    host.emit('playerDamage', victim, attacker, 0, 0, 123);
    host.emit('baseObjectRemove', vehicle);
    assert.equal(seen.length, 5, 'entity removal is not vehicle death');
    host.emit('vehicleDestroy', vehicle);
    assert.deepEqual(seen, [
        ['playerDamage', player, 7.5, 18], ['playerDamage', player, 0, 5],
        ['vehicleDamage', car, 12.25, 3.5], ['vehicleDamage', car, 0, 8], ['vehicleDamage', car, 2, 0],
        ['vehicleDeath', car],
    ], 'preserve separate loss channels, including fractional values, without attacker/weapon extras');
    assert.equal(car.valid, true, 'vehicle death does not remove the entity');
    mp.events.remove('playerDamage');
    host.emit('playerDamage', victim, attacker, 1, 2, 123);
    mp.events.reset();
    host.emit('vehicleDamage', vehicle, attacker, 1, 0, 2, 0, 123);
    host.emit('vehicleDestroy', vehicle);
    assert.equal(seen.length, 6);
    mp.events.add('playerDamage', () => seen.push('late'));
    mp.events.add('vehicleDamage', () => seen.push('late'));
    mp.events.add('vehicleDeath', () => seen.push('late'));
    mp.dispose();
    host.emit('playerDamage', victim, attacker, 1, 2, 123);
    host.emit('vehicleDamage', vehicle, attacker, 1, 0, 2, 0, 123);
    host.emit('vehicleDestroy', vehicle);
    assert.equal(seen.length, 6);
    assert.equal(host.events.size, 0);
    assert.equal(host.timers.size, 0);
});

test('native model changes preserve every transition without polling and keep remote built-ins isolated', t => {
    const host = makeHost();
    const { mint } = host;
    const player = new mint.Player(1);
    const vehicle = new mint.Vehicle(3);
    mint.Vehicle.all.push(vehicle);
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const wrappedPlayer = mp.players.at(1), wrappedVehicle = mp.vehicles.at(3);
    let poolReads = 0;
    for (const Type of [mint.Player, mint.Vehicle]) {
        const all = Type.all;
        Object.defineProperty(Type, 'all', { get() { poolReads++; return all; } });
    }
    const seen = [];
    const handler = (...args) => seen.push(args);
    host.emit('entityModelChange', player, 8, 10);
    mp.events.add('entityModelChange', handler);
    assert.equal(host.remote.has('entityModelChange'), false);
    assert.throws(() => wrappedPlayer.call('entityModelChange'), /Built-in/);
    assert.throws(() => mp.events.addProc('entityModelChange', handler), /Built-in/);
    host.receive('entityModelChange', player, vehicle, 99);
    host.tick();
    assert.deepEqual(seen, [], 'subscriptions do not replay changes or accept client-forged engine events');
    player.model = 11;
    host.emit('entityModelChange', player, 10, 11);
    player.model = 12;
    host.emit('entityModelChange', player, 11, 12);
    vehicle.model = 20;
    host.emit('entityModelChange', vehicle, 10, 20);
    assert.deepEqual(seen, [[wrappedPlayer, 10], [wrappedPlayer, 11], [wrappedVehicle, 10]],
        'each native transition arrives immediately with the canonical wrapper and RAGE old-model argument only');
    host.tick();
    assert.equal(seen.length, 3, 'a later tick cannot replay already delivered transitions');
    assert.equal(host.timers.size, 0);
    assert.equal(poolReads, 0, 'model subscriptions and events do not enumerate native pools');
    mp.events.remove('entityModelChange', handler);
    host.emit('entityModelChange', player, 12, 13);
    mp.events.add('entityModelChange', handler);
    mp.events.reset();
    host.emit('entityModelChange', player, 13, 14);
    mp.events.add('entityModelChange', handler);
    assert.equal(poolReads, 0);
    mp.dispose();
    host.emit('entityModelChange', player, 14, 15);
    assert.equal(seen.length, 3, 'remove, reset and disposal stop delivery to old subscribers');
    assert.equal(host.timers.size, 0);
    assert.equal(host.events.size, 0);
});

test('player streaming uses validated ready-client relays without a timer or streamedEntities reads', t => {
    const host = makeHost();
    const { mint } = host;
    const observer = new mint.Player(1);
    const target = new mint.Player(2);
    const vehicle = new mint.Vehicle(3);
    mint.Vehicle.all.push(vehicle);
    let streamReads = 0;
    for (const player of mint.Player.all) {
        Object.defineProperty(player, 'streamedEntities', {
            get() { streamReads++; throw new Error('Server stream snapshots must not be polled'); },
        });
    }
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const source = mp.players.at(1), streamed = mp.players.at(2);
    const seen = [];
    for (const name of ['playerStreamIn', 'playerStreamOut']) {
        mp.events.add(name, (...args) => seen.push([name, ...args]));
        assert.equal(host.remote.has(name), false);
        assert.throws(() => source.call(name), /Built-in/);
        assert.throws(() => mp.events.addProc(name, () => {}), /Built-in/);
        host.receive(name, observer, target);
    }
    const relay = (...args) => host.receive('mint:ragemp:player:stream', observer, ...args);
    const reset = () => host.receive('mint:ragemp:player:stream:reset', observer);
    relay(target.id, true);
    assert.deepEqual(seen, [], 'the client resource must be ready before reporting streaming');
    host.receive('mint:ragemp:ready', observer);
    for (const args of [[], [target.id], [target.id, 1], [target.id, 'true'], [target.id, true, 'extra'], [target, true],
        ['2', true], [0, true], [-1, true], [1.5, true], [NaN, true], [Infinity, true], [2 ** 32, true],
        [observer.id, true], [vehicle.id, true], [999, true]]) relay(...args);
    host.receive('mint:ragemp:player:stream', { id: observer.id, valid: true }, target.id, true);
    host.receive('mint:ragemp:player:stream', vehicle, target.id, true);
    target.valid = false;
    relay(target.id, true);
    target.valid = true;
    assert.deepEqual(seen, [], 'only uint32 IDs resolving to a different native Player are accepted');
    relay(target.id, true);
    relay(target.id, true);
    relay(target.id, false);
    relay(target.id, false);
    assert.deepEqual(seen, [['playerStreamIn', streamed, source], ['playerStreamOut', streamed, source]]);
    relay(target.id, true);
    observer.valid = false;
    relay(target.id, false);
    reset();
    observer.valid = true;
    relay(target.id, true);
    assert.equal(seen.length, 3, 'invalid senders cannot mutate a recorded stream relationship');
    host.receive('mint:ragemp:player:stream:reset', observer, 'extra');
    relay(target.id, true);
    assert.equal(seen.length, 3, 'reset accepts no client payload');
    reset();
    assert.equal(seen.length, 3, 'resource reset clears bookkeeping without fabricating stream-out');
    relay(target.id, true);
    assert.deepEqual(seen.at(-1), ['playerStreamIn', streamed, source]);
    assert.equal(seen.length, 4, 'a fresh snapshot can restore the relationship after reset');
    mp.events.remove(['playerStreamIn', 'playerStreamOut']);
    relay(target.id, false);
    mp.events.add('playerStreamIn', (...args) => seen.push(['playerStreamIn', ...args]));
    relay(target.id, true);
    assert.equal(seen.length, 5, 'bookkeeping remains current without RAGE subscribers');
    host.tick();
    assert.equal(host.timers.size, 0);
    assert.equal(streamReads, 0);
    mp.dispose();
    relay(target.id, false);
    assert.equal(seen.length, 5);
    assert.equal(host.remote.size, 0);
});

test('streaming disconnect cleanup emits a target out once before quit and forgets observers', t => {
    const host = makeHost();
    const { mint } = host;
    const observer = new mint.Player(1);
    const target = new mint.Player(2);
    const other = new mint.Player(3);
    const mp = createServerBridge(mint);
    t.after(() => mp.dispose());
    const source = mp.players.at(1), streamed = mp.players.at(2), secondObserver = mp.players.at(3);
    const seen = [];
    for (const name of ['playerStreamIn', 'playerStreamOut', 'playerQuit']) {
        mp.events.add(name, (...args) => seen.push([name, ...args]));
    }
    for (const player of [observer, other]) host.receive('mint:ragemp:ready', player);
    host.receive('mint:ragemp:player:stream', observer, target.id, true);
    host.receive('mint:ragemp:player:stream', other, target.id, true);
    seen.length = 0;
    target.valid = false;
    host.emit('playerDisconnect', target, 'left', { name: 'Departed' });
    assert.deepEqual(seen, [
        ['playerStreamOut', streamed, source], ['playerStreamOut', streamed, secondObserver],
        ['playerQuit', streamed, 'disconnect', 'left'],
    ]);
    host.receive('mint:ragemp:player:stream', observer, target.id, false);
    host.receive('mint:ragemp:player:stream', other, target.id, false);
    assert.equal(seen.length, 3, 'late client destroys do not repeat disconnect stream-out');

    host.receive('mint:ragemp:player:stream', observer, other.id, true);
    seen.length = 0;
    observer.valid = false;
    host.emit('playerDisconnect', observer, 'left');
    assert.deepEqual(seen, [['playerQuit', source, 'disconnect', 'left']],
        'observer departure discards its relationships without fake target stream-outs');
    seen.length = 0;
    other.valid = false;
    host.emit('playerDisconnect', other, 'left');
    assert.deepEqual(seen, [['playerQuit', secondObserver, 'disconnect', 'left']]);
    assert.equal(host.timers.size, 0);
});

test('lifecycle relays use real identities and disconnect snapshots without private fields', () => {
    const host = makeHost();
    const { mint, sent } = host;
    const first = new mint.Player(1);
    const second = new mint.Player(2);
    const mp = createServerBridge(mint);
    host.receive('mint:ragemp:ready', first);
    assert.deepEqual(sent.find(([, name]) => name === 'mint:ragemp:lifecycle:join'),
        [first, 'mint:ragemp:lifecycle:join', second.id, true]);
    const before = sent.filter(([, name]) => name === 'mint:ragemp:lifecycle:join').length;
    host.receive('mint:ragemp:ready', first);
    assert.equal(sent.filter(([, name]) => name === 'mint:ragemp:lifecycle:join').length, before);
    const third = new mint.Player(3);
    host.emit('playerConnect', third);
    assert.deepEqual(sent.at(-1), [first, 'mint:ragemp:lifecycle:join', third.id]);
    host.emit('playerDeath', first, second, 123);
    assert.deepEqual(sent.at(-1), [first, 'mint:ragemp:lifecycle:death', 123, second]);
    const deathCount = sent.length;
    host.emit('playerDeath', second, first, 123);
    assert.equal(sent.length, deathCount, 'no relay before the victim resource is ready');
    second.valid = false;
    host.emit('playerDisconnect', second, 'bye', {
        name: 'known name', health: 175, position: { x: 1, y: 2, z: 3 }, authToken: 'never send', ip: 'private',
    });
    assert.deepEqual(sent.at(-1).slice(0, 3), [first, 'mint:ragemp:lifecycle:quit', second.id]);
    assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1)[3])),
        { name: 'known name', health: 175, position: { x: 1, y: 2, z: 3 } });
    const named = mp.players.at(third.id);
    named.name = 'Character alias';
    assert.equal(third.name, 'test player');
    let quitName, quitIp;
    mp.events.add('playerQuit', player => { quitName = player.name; quitIp = player.ip; });
    third.synced.clear();
    third.valid = false;
    const nativeSnapshot = Object.freeze({ name: 'authenticated identity', health: 180 });
    host.emit('playerDisconnect', third, 'bye', nativeSnapshot);
    assert.equal(quitName, 'Character alias');
    assert.equal(quitIp, '127.0.0.1', 'Server quit handlers retain the connection IP absent from the native snapshot');
    assert.equal(Object.hasOwn(nativeSnapshot, 'ip'), false, 'Private identity is never added to the native snapshot');
    assert.equal(nativeSnapshot.name, 'authenticated identity', 'The core snapshot must not be mutated');
    assert.deepEqual(sent.at(-1).slice(0, 3), [first, 'mint:ragemp:lifecycle:quit', third.id]);
    assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1)[3])), { name: 'Character alias', health: 180 });
    mp.dispose();
    assert.equal(host.remote.size, 0);
});

test('start-exit reports require a ready current occupant and deduplicate client intent', async () => {
    const host = makeHost();
    const { mint } = host;
    const player = new mint.Player(1);
    const vehicle = new mint.Vehicle(2);
    const other = new mint.Vehicle(3);
    mint.Vehicle.all.push(vehicle, other);
    player.vehicle = vehicle;
    player.seat = 1;
    const mp = createServerBridge(mint);
    const seen = [];
    const handler = (...args) => seen.push(args);
    mp.events.add('playerStartExitVehicle', handler);
    const report = (...args) => host.receive('mint:ragemp:vehicle:startExit', player, ...args);
    report(vehicle, 0, true);
    assert.deepEqual(seen, [], 'an unready client cannot report compatibility events');
    host.receive('mint:ragemp:ready', player);
    report(other, 0, true);
    report(vehicle, 1, true);
    report(vehicle, 0, 'true');
    host.receive('playerStartExitVehicle', player);
    assert.deepEqual(seen, []);
    report(vehicle, 0, true);
    report(vehicle, 0, true);
    assert.deepEqual(seen, [[mp.players.at(1)]]);
    mp.events.remove('playerStartExitVehicle', handler);
    report(vehicle, 0, false);
    mp.events.add('playerStartExitVehicle', handler);
    report(vehicle, 0, true);
    assert.equal(seen.length, 1, 'cancel/restart spam is rate limited');
    await new Promise(resolve => setTimeout(resolve, 260));
    report(vehicle, 0, true);
    assert.equal(seen.length, 2, 'cancellation clears intent even while no handler is subscribed');
    host.emit('playerLeftVehicle', player, vehicle, 1);
    player.vehicle = null;
    report(vehicle, 0, true);
    assert.equal(seen.length, 2);
    player.vehicle = vehicle;
    host.emit('playerEnteredVehicle', player, vehicle, 1);
    report(vehicle, 0, true);
    assert.equal(seen.length, 3, 'a new occupancy resets the departure intent');
    player.valid = false;
    report(vehicle, 0, true);
    assert.equal(seen.length, 3);
    mp.dispose();
    assert.equal(host.remote.size, 0);
});

test('incomingConnection is a lazy admission vote with RAGE true-to-cancel semantics', () => {
    const host = makeHost();
    const mp = createServerBridge(host.mint);
    assert.equal(host.events.has('connectionQueueAdd'), false);
    let accepted = 0;
    const declines = [];
    const info = {
        ip: '127.0.0.1', hwidHash: 'mint-installation', socialClubName: 'name', socialID: '123',
        accept() { accepted++; }, decline(reason) { declines.push(reason); },
    };
    const seen = [];
    const first = (...args) => { seen.push(args); return false; };
    const second = () => true;
    mp.events.add('incomingConnection', first);
    assert.equal(host.remote.has('incomingConnection'), false);
    host.receive('incomingConnection', info);
    assert.equal(seen.length, 0);
    host.emit('connectionQueueAdd', info);
    assert.deepEqual(seen, [['127.0.0.1', 'mint-installation', 'name', '123', undefined]]);
    assert.equal(accepted, 1);
    mp.events.add('incomingConnection', second);
    const listener = host.events.get('connectionQueueAdd')[0];
    assert.equal(listener(info), false);
    assert.equal(accepted, 1);
    assert.equal(declines.length, 1);
    mp.events.remove('incomingConnection', first);
    mp.events.remove('incomingConnection', second);
    assert.equal(host.events.has('connectionQueueAdd'), false);
    mp.events.add('incomingConnection', async () => true);
    assert.throws(() => host.emit('connectionQueueAdd', info), /synchronously/);
    assert.equal(accepted, 1);
    mp.events.reset();
    assert.equal(host.events.has('connectionQueueAdd'), false);
    mp.events.add('incomingConnection', () => { throw new Error('broken vote'); });
    assert.throws(() => host.emit('connectionQueueAdd', info), /broken vote/);
    assert.equal(accepted, 1);
    mp.dispose();
    assert.equal(host.events.size, 0);
});


test('trailer notifications use typed host relations and cannot be sent by clients', async () => {
    const host = makeHost();
    const { mint, remote, rpc } = host;
    const mp = createServerBridge(mint);
    const parent = new mint.Vehicle(301), child = new mint.Vehicle(302);
    const player = new mint.Player(7);
    mint.Vehicle.all.push(parent, child);
    const wrappedParent = mp.vehicles.at(301), wrappedChild = mp.vehicles.at(302);
    const changes = [];
    for (const name of ['trailerAttached', 'trailerDetached']) {
        mp.events.add(name, (...args) => changes.push([name, ...args]));
        assert.equal(remote.has(name), false);
        assert.throws(() => mp.events.addProc(name, () => {}), /Built-in/);
        assert.equal(rpc.has(name), false);
        host.receive(name, player, parent, child);
    }
    for (const kind of Object.values(mint.AttachmentKind)) {
        host.emit('entityAttached', parent, child, kind);
        host.emit('entityDetached', parent, child, kind);
    }
    host.emit('entityAttached', player, child, mint.AttachmentKind.TrailerHitch);
    host.emit('vehicleAttach', parent, child);
    host.emit('vehicleDetach', parent, child);
    assert.deepEqual(changes, [
        ['trailerAttached', wrappedParent, wrappedChild],
        ['trailerDetached', wrappedParent, wrappedChild],
    ]);
    const wrappedPlayer = mp.players.at(7);
    for (const name of ['trailerAttached', 'trailerDetached']) {
        assert.throws(() => wrappedPlayer.call(name), /Built-in/);
        await assert.rejects(wrappedPlayer.callProc(name), /Built-in/);
    }
    mp.dispose();
    host.emit('entityAttached', parent, child, mint.AttachmentKind.TrailerHitch);
    assert.equal(changes.length, 2);
});
