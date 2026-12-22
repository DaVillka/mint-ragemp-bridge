import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Inject only the two native modules; execute the actual client implementation unchanged below its imports.
const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
    .replace("import * as mint from 'mint-client';", '')
    .replace("import * as natives from 'natives';", '');
const token = '01234567-89ab-4cde-8fab-0123456789ab';
const otherToken = 'fedcba98-7654-4321-8fab-0123456789ab';
function fixture() {
    const events = new Map(), vehicles = [], calls = [];
    let handler, clock = 0, onTick = () => {}, initialHandle = 10, failModel = false;
    const player = { remoteID: 7, scriptID: 70, model: 1885233650, isDead: false,
        position: { x: 1, y: 2, z: 3 }, dimension: 4 };
    const mint = {
        Player: { local: player }, hash: name => name === 'asea' ? 1234 : 42,
        onRpc(name, fn) { assert.equal(name, 'mint:ragemp:acceptance'); handler = fn; },
        on(name, fn) { events.set(name, fn); },
        setTimeout(fn, delay) { clock += delay; onTick(); queueMicrotask(fn); },
    };
    const natives = {
        getPedDrawableVariation: () => 4, getPedTextureVariation: () => 2,
        getPedPaletteVariation: () => 1, getNumberOfPedDrawableVariations: () => 10,
        getEntityModel: () => { if (failModel) throw new Error('native failed'); return 1234; },
    };
    const mp = { players: { local: player }, vehicles: {
        atRemoteId: id => vehicles.find(vehicle => vehicle.id === id),
        new(model, position, options) {
            assert.equal(model, 'blista'); assert.equal(options.dimension, 4);
            assert.equal(position.x, 9);
            const vehicle = { id: vehicles.length + 1, valid: true, handle: initialHandle,
                freezePosition: value => calls.push(['freeze', value]),
                setCollision: (...args) => calls.push(['collision', ...args]),
                destroy() { assert.equal(this.valid, true, 'Destroy must run only once'); this.valid = false; calls.push(['destroy']); },
                set model(value) { calls.push(['model', value]); this.handle = 11; },
            };
            vehicles.push(vehicle);
            return vehicle;
        },
    } };
    vm.runInNewContext(source, { mint, natives, mp, Date: { now: () => clock } }, { filename: 'acceptance/client.js' });
    return { player, calls, vehicles, events,
        request: (operation, value = {}, nonce = token, id = 7) => handler(nonce, id, operation, value),
        tick: fn => { onTick = fn; },
        deferSpawn: () => { initialHandle = 0; },
        failModel: () => { failModel = true; },
    };
}

const f = fixture();
await assert.rejects(f.request('begin', {}, token, 8), /participant/);
await assert.rejects(f.request('begin', {}, 'invalid'), /participant/);
await assert.rejects(f.request('model'), /Unknown acceptance run/);
const started = await f.request('begin');
assert.equal(started.token, token);
assert.equal(started.clothes.drawable, 4);
assert.equal(started.drawable, 5);
await assert.rejects(f.request('begin'), /already active/);
await assert.rejects(f.request('model', {}, otherToken), /Unknown acceptance run/);
await assert.rejects(f.request('execute', { code: 'globalThis.injected = true' }), /Unknown acceptance operation/);
await assert.rejects(f.request('vehicle', { id: -1, visible: true }), /Invalid vehicle probe/);
await assert.rejects(f.request('inspect', { id: NaN }), /Invalid inspect probe/);
await assert.rejects(f.request('inspect', { id: 1 }), /Streamed vehicle getters/);
await assert.rejects(f.request('clothes', { drawable: NaN, texture: 0, palette: 0 }), /Invalid clothes probe/);
assert.equal(f.vehicles.length, 0, 'Rejected commands must not create entities');
await f.request('model');
assert.deepEqual(f.calls, [['freeze', true], ['collision', false, false], ['model', 1234], ['destroy']]);
assert.equal(f.vehicles[0].valid, false);
await f.request('clothes', { drawable: 4, texture: 2, palette: 1 });
await assert.rejects(f.request('vehicle', { id: 99, visible: true }), /8 seconds/);
await f.request('end');
await assert.rejects(f.request('model'), /Unknown acceptance run/);

const failure = fixture();
await failure.request('begin');
failure.failModel();
await assert.rejects(failure.request('model'), /native failed/);
assert.equal(failure.vehicles[0].valid, false);

for (const event of ['resourceStop', 'disconnect']) {
    const stopped = fixture();
    await stopped.request('begin');
    stopped.deferSpawn();
    stopped.tick(() => stopped.events.get(event)());
    await assert.rejects(stopped.request('model'), /expired/);
    assert.equal(stopped.vehicles[0].valid, false);
    assert.equal(stopped.calls.filter(([name]) => name === 'destroy').length, 1);
}
console.log('Acceptance client authorization, fixed operations, timeout and cleanup checks passed');
