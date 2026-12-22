import assert from 'node:assert/strict';
import test from 'node:test';
import { createLabelOcclusion } from './label-occlusion.js';
import { labelLosKey } from './entities.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, count = 1, settings) {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const ticks = new Set(), listeners = new Map(), probes = [], errors = [];
    const labels = Array.from({ length: count }, () => ({ valid: true, visible: true,
        los: true, isStreamedIn: true, pos: { x: 1, y: 2, z: 3 }, hidden: 0,
        hideThisFrame() { this.hidden++; } }));
    let lists = 0;
    const mint = {
        TextLabel: { get all() { lists++; return labels; } }, Player: { local: { scriptID: 44 } },
        getCamPos: () => ({ x: 0, y: 0, z: 0 }), logError: error => errors.push(error),
        everyTick: fn => { ticks.add(fn); return fn; }, clearEveryTick: fn => ticks.delete(fn),
        on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
        off: (name, fn) => listeners.get(name)?.delete(fn),
    };
    const manager = createLabelOcclusion(mint, { wrap: host => host }, {
        testPointToPointAsync: (...args) => new Promise((resolve, reject) => probes.push({ args, resolve, reject })),
    }, settings);
    t.after(() => { manager.dispose(); assert.equal(ticks.size, 0);
        assert.ok([...listeners.values()].every(set => set.size === 0)); });
    return { labels, probes, errors, manager, ticks, get lists() { return lists; },
        advance: ms => { now += ms; },
        tick: () => { for (const fn of [...ticks]) fn(); },
        emit: (name, ...args) => { for (const fn of [...(listeners.get(name) ?? [])]) fn(...args); },
    };
}

test('label probes reuse the candidate set between events and respect the configured budget', async t => {
    const f = fixture(t, 8, { maxPending: 4, retryMs: 250, expiryMs: 500 });
    f.tick(); await flush();
    assert.equal(f.probes.length, 4);
    for (const probe of f.probes) probe.resolve(undefined);
    await flush();
    f.tick(); await flush();
    assert.equal(f.probes.length, 8);
    for (const probe of f.probes.slice(4)) probe.resolve(undefined);
    await flush();
    for (const label of f.labels.slice(0, 4)) f.emit('baseObjectRemove', label);
    f.advance(249); f.tick(); await flush();
    assert.equal(f.probes.length, 8);
    f.advance(2); f.tick(); await flush();
    assert.equal(f.probes.length, 12);
    assert.equal(f.probes[8].args[1], f.labels[4].pos);
    assert.equal(f.lists, 1);
});

test('LOS suppresses local frames until a clear ray without changing server visibility or fonts', async t => {
    const f = fixture(t);
    f.labels[0].font = 'Inter';
    f.tick(); await flush();
    assert.equal(f.labels[0].hidden, 1);
    assert.equal(f.probes[0].args[2], 44, 'Ignore the local player, not the server ID');
    f.probes[0].resolve(undefined); await flush();
    f.tick();
    assert.equal(f.labels[0].hidden, 1);
    f.advance(101); f.tick(); await flush();
    f.probes[1].resolve({ position: { x: 0.5, y: 1, z: 1.5 } }); await flush();
    f.tick();
    assert.equal(f.labels[0].hidden, 2);
    assert.equal(f.labels[0].visible, true);
    assert.equal(f.labels[0].font, 'Inter');
    f.labels[0].los = false;
    f.tick();
    assert.equal(f.ticks.size, 0);
});

test('LOS bounds concurrent probes, visits later labels and rejects stale completions', async t => {
    const f = fixture(t, 12);
    f.tick(); await flush();
    assert.equal(f.probes.length, 8);
    f.tick(); await flush();
    assert.equal(f.probes.length, 8);
    f.probes[0].resolve(undefined); await flush();
    f.tick(); await flush();
    assert.equal(f.probes.length, 9);
    assert.equal(f.probes[8].args[1], f.labels[8].pos);
    f.emit('disconnect');
    f.emit('connectionComplete');
    f.tick(); await flush();
    assert.equal(f.probes.length, 9, 'Stale in-flight probes still count against the concurrency bound');
    f.emit('disconnect');
    for (const probe of f.probes) probe.resolve(undefined);
    await flush();
    assert.equal(f.ticks.size, 0);
    f.emit('connectionComplete');
    f.tick(); await flush();
    assert.equal(f.probes.length, 17, 'Reconnect starts fresh samples');
    const staleTick = [...f.ticks][0];
    f.manager.dispose();
    const hidden = f.labels.map(label => label.hidden);
    staleTick();
    assert.deepEqual(f.labels.map(label => label.hidden), hidden);
    for (const probe of f.probes) probe.reject(new Error('stale'));
    await flush();
    assert.deepEqual(f.errors, []);
});

test('the NPC at a label anchor does not occlude its own label', async t => {
    const f = fixture(t);
    const label = f.labels[0];
    const ped = { type: 'ped', valid: true, position: { ...label.pos } };
    for (const [entity, hidden] of [[ped, false], [{ ...ped, position: { ...label.pos, z: 2 } }, true],
        [{ ...ped, type: 'object' }, true], [{ ...ped, valid: false }, true], [0, true]]) {
        f.tick(); await flush();
        f.probes.at(-1).resolve({ entity }); await flush();
        const before = label.hidden;
        f.tick();
        assert.equal(label.hidden - before, Number(hidden));
        f.advance(101);
    }
});

test('stream churn does not discard in-flight probe accounting', async t => {
    const f = fixture(t, 16);
    f.tick(); await flush();
    for (const label of f.labels.slice(0, 8)) label.isStreamedIn = false;
    f.tick(); await flush();
    assert.equal(f.probes.length, 8);
    f.probes[0].resolve(undefined); await flush();
    f.tick(); await flush();
    assert.equal(f.probes.length, 9);
    assert.equal(f.probes[8].args[1], f.labels[8].pos);
});

test('metadata enables LOS lazily and failed or expired samples stay hidden', async t => {
    const f = fixture(t, 0);
    assert.equal(f.ticks.size, 0);
    const label = { valid: true, visible: true, isStreamedIn: true, los: true,
        pos: { x: 1, y: 2, z: 3 }, hidden: 0, hideThisFrame() { this.hidden++; } };
    f.labels.push(label);
    f.emit('syncedMetaChange', label, labelLosKey, true);
    f.tick(); await flush();
    f.probes[0].reject(new Error('probe timeout')); await flush();
    f.tick(); await flush();
    assert.equal(f.errors.length, 1);
    assert.equal(f.probes.length, 1, 'Errors back off instead of retrying each frame');
    f.advance(1001); f.tick(); await flush();
    f.probes[1].resolve(undefined); await flush();
    const hidden = label.hidden;
    f.tick(); assert.equal(label.hidden, hidden);
    f.advance(251); f.tick(); assert.equal(label.hidden, hidden + 1);
    label.valid = false; f.tick();
    assert.equal(f.ticks.size, 0);
});
