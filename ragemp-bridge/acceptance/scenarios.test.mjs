import assert from 'node:assert/strict';
import { runAcceptance } from './scenarios.js';

function fixture(fail = '', stopDuringClothes = false) {
    const original = { drawable: 4, texture: 2, palette: 1 }, calls = [], passed = [], writes = [];
    let cleanup, destroyed = 0;
    const player = { valid: true, dimension: 3, position: { x: 1, y: 2, z: 3 },
        getClothes: () => ({ ...original }),
        setClothes: (...args) => { writes.push(args); return true; },
    };
    const vehicle = { id: 9, valid: true, destroy() { this.valid = false; destroyed++; } };
    const mp = { vehicles: { new(model, pos, options) {
        assert.equal(model, 'blista');
        assert.deepEqual(pos, { x: 7, y: 2, z: 5 });
        assert.equal(options.dimension, 3);
        return vehicle;
    } } };
    let probes = 0;
    const request = async (operation, value) => {
        calls.push(operation);
        if (operation === fail) throw new Error(`failed ${operation}`);
        if (operation === 'begin') return { clothes: original, drawable: 5 };
        if (operation === 'inspect') {
            assert.deepEqual(value, { id: 9 });
            assert.equal(probes, 1);
        }
        if (operation === 'vehicle') {
            assert.equal(value.id, 9);
            assert.equal(value.visible, [true, false, true, false, true][probes++]);
            if (probes === 2) assert.notEqual(vehicle.dimension, 3);
            if (probes === 3) assert.equal(vehicle.dimension, 3);
            if (probes === 4) assert.equal(vehicle.position.x, -8000);
            if (probes === 5) assert.equal(vehicle.position.x, 7);
        }
        if (operation === 'clothes' && stopDuringClothes) {
            cleanup();
            throw new Error('resource stopped');
        }
        return {};
    };
    return { run: () => runAcceptance({ mp, player, request, record: name => passed.push(name),
        check: () => {}, setCleanup: fn => { cleanup = fn; } }),
    calls, passed, writes, player, vehicle, cleanup: () => cleanup, destroyed: () => destroyed };
}

const success = fixture();
await success.run();
assert.equal(success.passed.length, 9);
assert.equal(success.destroyed(), 1);
assert.deepEqual(success.writes, [[11, 5, 0, 1], [11, 4, 2, 1]]);
assert.deepEqual(success.player.position, { x: 1, y: 2, z: 3 }, 'Acceptance must not move its participant');
assert.equal(success.calls.at(-1), 'end');
assert.equal(success.cleanup(), null);

for (const operation of ['begin', 'vehicle', 'inspect', 'model', 'clothes']) {
    const failing = fixture(operation);
    await assert.rejects(failing.run(), new RegExp(`failed ${operation}`));
    assert.equal(failing.destroyed(), operation === 'begin' ? 0 : 1);
    assert.equal(failing.calls.at(-1), 'end');
    assert.equal(failing.cleanup(), null);
    assert.deepEqual(failing.writes, operation === 'clothes' ? [[11, 5, 0, 1], [11, 4, 2, 1]] : []);
}
const stopped = fixture('', true);
await assert.rejects(stopped.run(), /resource stopped/);
assert.equal(stopped.destroyed(), 1, 'Stop and finally must share idempotent cleanup');
assert.deepEqual(stopped.writes, [[11, 5, 0, 1], [11, 4, 2, 1]]);
const restoreFailure = fixture();
restoreFailure.player.setClothes = (_component, drawable) => drawable !== 4;
await assert.rejects(restoreFailure.run(), /Failed to restore/);
assert.equal(restoreFailure.destroyed(), 1, 'Failed appearance restoration must still remove the vehicle');
console.log('Acceptance sequencing, failure cleanup and clothes restoration checks passed');
