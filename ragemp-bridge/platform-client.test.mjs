import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';
import { createPlatformClient } from './platform-client.js';

const prefix = 'mint:ragemp:platform:';
const catalogue = new Map(Object.values(nativeMap).map(([name, , args]) => [name, args.length]));

function fixture() {
    class Entity {
        valid = true;
        pos = { x: 0, y: 0, z: 0 };
        meta = new Map();
        constructor(id) { this.scriptID = id; }
        getSyncedMeta(key) { return this.meta.get(key); }
    }
    class Player extends Entity {}
    class Vehicle extends Entity {}
    class Ped extends Entity { frozen = false; }
    class Blip extends Entity { visible = true; }
    const player = Player.local = new Player(1);
    const vehicle = new Vehicle(2), ped = new Ped(3), blip = new Blip(4);
    Entity.streamedIn = [player, vehicle, ped];
    Blip.all = [blip];
    const callbacks = new Map(), ticks = new Set(), calls = [], messages = [];
    const on = (key, handler) => callbacks.set(key, handler);
    const off = (key, handler) => {
        assert.equal(callbacks.get(key), handler);
        callbacks.delete(key);
    };
    const mint = { Player, Vehicle, Ped, Entity, Blip, on, off, onServer: on, offServer: off,
        everyTick(fn) { ticks.add(fn); return fn; }, clearEveryTick(fn) { ticks.delete(fn); } };
    const state = { alpha: 153, mod: 2, kit: 1, variation: true, invincible: false };
    const handlers = {
        isIplActive: name => name === 'existing',
        getEntityAlpha: () => state.alpha,
        setEntityAlpha: (_, value) => { state.alpha = value - value % 51; },
        getVehicleModKit: () => state.kit,
        setVehicleModKit: (_, kit) => { state.kit = kit; },
        getVehicleMod: () => state.mod,
        getVehicleModVariation: () => state.variation,
        setVehicleMod: (_, kind, index, variation) => {
            assert.equal(kind, 48);
            state.mod = index;
            state.variation = variation;
        },
        getEntityCanBeDamaged: () => !state.invincible,
        setEntityInvincible: (_, value) => { state.invincible = value; },
        freezeEntityPosition: (_, value) => { ped.frozen = value; },
    };
    const natives = new Proxy(handlers, { get(target, name) {
        if (!catalogue.has(name)) return undefined;
        return (...args) => {
            assert.equal(args.length, catalogue.get(name), name);
            calls.push([name, ...args]);
            return target[name]?.(...args);
        };
    } });
    const game = createGameApi(natives);
    const chat = { api: { push: message => messages.push(message) } };
    const install = () => createPlatformClient(mint, natives, game, chat, { unwrap: value => value });
    const emit = (name, ...args) => callbacks.get(name)?.(...args);
    const send = (name, ...args) => emit(prefix + name, ...args);
    const meta = (target, key, value) => {
        target.meta.set(prefix + key, value);
        emit('syncedMetaChange', target, prefix + key, value);
    };
    const tick = () => { for (const callback of ticks) callback(); };
    return { install, send, emit, meta, player, vehicle, ped, blip, state, calls, messages, callbacks, ticks, tick, handlers };
}

test('C# server messages use the current chat and the GTA feed with flashing and picture fields', () => {
    const { install, send, messages, calls, callbacks } = fixture();
    const dispose = install();
    send('chat', 'Привет');
    send('notification', 'ok', false);
    send('pictureNotification', 'CHAR', 'Agent', 'Mail', 'text', true, 3n);
    assert.deepEqual(messages, ['Привет']);
    assert.deepEqual(calls, [
        ['beginTextCommandThefeedPost', 'STRING'], ['addTextComponentSubstringPlayerName', 'ok'],
        ['endTextCommandThefeedPostTicker', false, true],
        ['beginTextCommandThefeedPost', 'STRING'], ['addTextComponentSubstringPlayerName', 'text'],
        ['endTextCommandThefeedPostMessagetext', 'CHAR', 'CHAR', true, 3, 'Agent', 'Mail'],
        ['endTextCommandThefeedPostTicker', true, true],
    ]);
    dispose();
    dispose();
    assert.equal(callbacks.size, 0);
});

test('world XYZ and unsigned hashes survive, repeated model hides and IPL changes unwind on disconnect', () => {
    const { install, send, emit, calls } = fixture();
    const dispose = install();
    const xyz = { x: 1, y: 2, z: 3 };
    send('velocity', xyz);
    send('hideProp', 0xffffffffn, xyz, 5);
    send('hideProp', 0xffffffff, xyz, 5);
    send('ipl', 'existing', false);
    send('ipl', 'new', true);
    emit('disconnect');
    assert.deepEqual(calls, [
        ['setEntityVelocity', 1, 1, 2, 3],
        ['createModelHideExcludingScriptObjects', 1, 2, 3, 5, 0xffffffff, false],
        ['isIplActive', 'existing'], ['removeIpl', 'existing'],
        ['isIplActive', 'new'], ['requestIpl', 'new'],
        ['requestIpl', 'existing'], ['removeIpl', 'new'], ['removeModelHide', 1, 2, 3, 5, 0xffffffff, false],
    ]);
    calls.length = 0;
    send('ipl', 'next', true);
    dispose();
    assert.deepEqual(calls, [['isIplActive', 'next'], ['requestIpl', 'next'], ['removeIpl', 'next']]);
});

test('late handles receive metadata on stream-in and release restores the prior kit, variation and alpha', () => {
    const { install, meta, send, emit, player, vehicle, state } = fixture();
    vehicle.meta.set(prefix + 'liveryMod', -1);
    const dispose = install();
    assert.deepEqual([state.kit, state.mod, state.variation], [0, -1, false]);
    player.scriptID = 0;
    meta(player, 'alpha', 127n);
    assert.equal(state.alpha, 153);
    player.scriptID = 5;
    emit('spawned');
    assert.equal(state.alpha, 102);
    send('entityAlpha', player, 69);
    send('vehicleMod', vehicle, 48n, 4n);
    assert.deepEqual([state.alpha, state.mod], [51, 4]);
    meta(player, 'alpha', undefined);
    assert.equal(state.alpha, 153);
    dispose();
    assert.deepEqual([state.kit, state.mod, state.variation], [1, 2, true]);
});

test('do not restore edits made by another script, replacement handles or streamed out entities', () => {
    const { install, send, emit, player, vehicle, state, calls } = fixture();
    const dispose = install();
    send('entityAlpha', player, 102);
    send('vehicleMod', vehicle, 48, -1);
    player.scriptID = 9;
    state.mod = 7;
    emit('disconnect');
    assert.deepEqual([state.alpha, state.mod], [102, 7]);
    send('entityAlpha', player, 0);
    emit('gameEntityDestroy', player);
    calls.length = 0;
    dispose();
    assert.deepEqual(calls, []);
});

test('duplicate server event and metadata write once, later edits preserve a new baseline', () => {
    const { install, meta, send, player, state, calls } = fixture();
    const dispose = install();
    send('entityAlpha', player, 124);
    meta(player, 'alpha', 124n);
    assert.equal(calls.filter(([name]) => name === 'setEntityAlpha').length, 1);
    state.alpha = 204;
    send('entityAlpha', player, 124);
    assert.equal(state.alpha, 102);
    dispose();
    assert.equal(state.alpha, 204);
});

test('ped flags only request additional protections and release them without changing control', () => {
    const { install, meta, ped, state, calls } = fixture();
    const dispose = install();
    meta(ped, 'pedFlags', [false, false, false, true]);
    assert.deepEqual(calls, []);
    meta(ped, 'pedFlags', [true, true, true, false]);
    assert.ok(ped.frozen && state.invincible);
    dispose();
    assert.ok(!ped.frozen && !state.invincible);
});

test('blip distance polling exists only while required and leaves already hidden blips alone', () => {
    const { install, meta, player, blip, ticks, tick } = fixture();
    blip.meta.set(prefix + 'blipDrawDistance', 5);
    const dispose = install();
    assert.equal(ticks.size, 1);
    player.pos.z = 5;
    tick();
    assert.equal(blip.visible, true);
    player.pos.z = 6;
    tick();
    assert.equal(blip.visible, false);
    meta(blip, 'blipDrawDistance', 0);
    assert.equal(blip.visible, true);
    assert.equal(ticks.size, 0);
    blip.visible = false;
    meta(blip, 'blipDrawDistance', 9);
    tick();
    dispose();
    assert.equal(blip.visible, false);
    assert.equal(ticks.size, 0);
});

test('unrelated JS servers and invalid payloads cause no game calls or ticks', () => {
    const { install, emit, send, meta, vehicle, ped, player, messages, calls, ticks } = fixture();
    const dispose = install();
    emit('syncedMetaChange', player, 'mint:ragemp:entityAlpha', 0);
    emit('go:platform:chat', 'other');
    send('chat', 'bad\0');
    send('velocity', { x: 1, y: 2, z: NaN });
    send('pictureNotification', 'pic', null, 'subject', 'bad', true, 1);
    send('notification', 'ok', 1);
    send('ipl', '', true);
    send('hideProp', 0x100000000n, player.pos, 5);
    send('vehicleMod', vehicle, 49, 1);
    send('vehicleMod', player, 48, 1);
    send('entityAlpha', vehicle, 256);
    meta(ped, 'pedFlags', [1, true, true, true]);
    dispose();
    assert.deepEqual([calls, messages, ticks.size], [[], [], 0]);
});

test('a failed native restoration does not prevent subsequent cleanup', () => {
    const { install, send, handlers, player, callbacks, state } = fixture();
    const dispose = install();
    send('ipl', 'new', true);
    send('entityAlpha', player, 0);
    handlers.removeIpl = () => { throw new Error('native unavailable'); };
    assert.throws(dispose, /native unavailable/);
    assert.equal(callbacks.size, 0);
    assert.equal(state.alpha, 153);
});
