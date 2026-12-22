import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNametags } from './nametags.js';

function fixture() {
    const texts = [];
    const rectangles = [];
    const bones = [];
    const local = { valid: true, pos: { x: 1, y: 2, z: 3 } };
    const mint = { Player: { local, all: [local] }, getScreenResolution: () => ({ x: 1000, y: 500 }) };
    const natives = Object.fromEntries(['setTextFont', 'setTextScale', 'setTextColour', 'setTextCentre',
        'beginTextCommandDisplayText', 'addTextComponentSubstringPlayerName', 'endTextCommandDisplayText',
        'setTextOutline', 'drawRect'].map(name => [name, () => {}]));
    natives.getPedBoneCoords = handle => { bones.push(handle); return { x: handle / 10, y: 0.25, z: 4 }; };
    natives.getScreenCoordFromWorldCoord = (x, y) => [true, x, y];
    const wrappers = new WeakMap();
    const entities = { wrap(host) {
        if (!wrappers.has(host)) wrappers.set(host, { name: `Player ${host.scriptID}`, health: 50, maxHealth: 100 });
        return wrappers.get(host);
    } };
    const game = { graphics: {
        drawText: (...args) => texts.push(args),
        drawRect: (...args) => rectangles.push(args),
    } };
    let changes = 0;
    const component = createNametags(mint, natives, entities, game, () => {}, () => { changes++; });
    function player(handle, state = {}) {
        const host = { valid: true, isStreamedIn: true, scriptID: handle, pos: { x: 4, y: 6, z: 3 }, ...state };
        mint.Player.all.push(host);
        return host;
    }
    return { mint, natives, entities, texts, rectangles, bones, player, component, api: component.api, get changes() { return changes; } };
}

test('nametags preserve opt-in custom rendering and cull invalid or off-screen players', () => {
    const f = fixture();
    const visible = f.player(1);
    f.player(2, { valid: false });
    f.player(3, { isStreamedIn: false });
    f.player(0);
    f.player(20);
    f.player(4, { pos: { x: NaN, y: 0, z: 0 } });
    assert.equal(f.component.frame(), undefined);
    assert.equal(f.component.active, false);
    assert.deepEqual(f.bones, []);
    f.api.enabled = false;
    assert.deepEqual(f.component.frame(), [[f.entities.wrap(visible), 0.1, 0.25, 25]]);
    assert.deepEqual(f.bones, [1, 20]);
    assert.deepEqual(f.texts, []);
    assert.deepEqual(f.rectangles, []);
    visible.isStreamedIn = false;
    assert.deepEqual(f.component.frame(), []);
    visible.isStreamedIn = true;
    f.mint.Player.local.valid = false;
    assert.deepEqual(f.component.frame(), []);
});

test('nametags sort squared distances and return styled world coordinates on request', () => {
    const f = fixture();
    const far = f.player(1, { vehicle: {} });
    const near = f.player(2, { pos: { x: 1, y: 2, z: 4 } });
    f.api.enabled = false;
    f.api.orderByDistance = true;
    f.api.useScreen2dCoords = false;
    f.api.set({ offset: 0.5, veh_offset: 1.5, hbar: null });
    assert.deepEqual(f.component.frame(), [
        [f.entities.wrap(near), 0.2, 0.25, 4.5, 1],
        [f.entities.wrap(far), 0.1, 0.25, 5.5, 25],
    ]);
    f.api.orderByDistance = false;
    assert.equal(f.component.frame()[0][0], f.entities.wrap(far));
    f.api.useScreen2dCoords = true;
    assert.equal(f.component.frame()[0].length, 4);
});

test('enabled nametags draw configured text and bounded health bars with an optional pixel border', () => {
    const f = fixture();
    const host = f.player(1);
    const suppliedColor = [10, 20, 30, 40];
    f.api.set({ font: 2, outline: false, size: 0.4, color: suppliedColor,
        hbar: { size: [0.1, 0.02], color: [1, 2, 3, 255], bg_color: [4, 5, 6, 64], border: true } });
    suppliedColor[0] = 255;
    f.api.enabled = true;
    assert.equal(f.component.active, true);
    f.component.frame();
    assert.deepEqual(f.texts, [['Player 1', [0.1, 0.25], {
        font: 2, scale: 0.4, color: [10, 20, 30, 40], outline: false, centre: true,
    }]]);
    assert.deepEqual(f.rectangles[0], [0.1, 0.25, 0.10200000000000001, 0.024, 0, 0, 0, 64]);
    assert.deepEqual(f.rectangles[1], [0.1, 0.25, 0.1, 0.02, 4, 5, 6, 64]);
    assert.deepEqual(f.rectangles[2], [0.07500000000000001, 0.25, 0.05, 0.02, 1, 2, 3, 255]);
    const wrapped = f.entities.wrap(host);
    wrapped.health = 1000;
    f.rectangles.length = 0;
    f.component.frame();
    assert.equal(f.rectangles[2][2], 0.1, 'health overflow never extends the bar');
    for (const [health, maximum] of [[0, 100], [-1, 100], [NaN, 100], [50, 0], [50, Infinity]]) {
        wrapped.health = health;
        wrapped.maxHealth = maximum;
        f.rectangles.length = 0;
        f.component.frame();
        assert.equal(f.rectangles.length, 2, 'invalid or empty health draws only border and background');
    }
    f.api.set({ hbar: null });
    f.rectangles.length = 0;
    f.component.frame();
    assert.deepEqual(f.rectangles, []);
});

test('nametags reject invalid configuration atomically and require actual drawing natives', () => {
    const f = fixture();
    f.player(1);
    f.api.update(2, false, 0.25, 0, 0, [0, 0, 0, 255], null);
    f.api.enabled = true;
    for (const configure of [
        () => { f.api.enabled = 0; },
        () => { f.api.orderByDistance = 'yes'; },
        () => { f.api.useScreen2dCoords = null; },
        () => { f.api.returnRenderNametags = 1; },
        () => f.api.set({ color: [256, 0, 0, 0] }),
        () => f.api.set({ color: new Array(4) }),
        () => f.api.set({ offset: NaN }),
        () => f.api.set({ font: 1.5 }),
        () => f.api.set({ hbar: { size: [0.1, -1] } }),
        () => f.api.set({ hbar: { size: [0.1, ,] } }),
        () => f.api.set({ hbar: false }),
    ]) assert.throws(configure, TypeError);
    assert.throws(() => f.api.set({ unknown: true }), /not supported/);
    assert.throws(() => f.api.set({ hbar: { unknown: true } }), /not supported/);
    f.component.frame();
    assert.equal(f.texts.at(-1)[2].font, 2);
    assert.equal(f.texts.at(-1)[2].scale, 0.25);
    assert.deepEqual(f.rectangles, []);
    delete f.natives.drawRect;
    assert.throws(() => f.api.update(), /drawRect.*unavailable/);
    f.component.frame();
    assert.equal(f.texts.at(-1)[2].font, 2);
    const missing = fixture();
    delete missing.natives.getPedBoneCoords;
    assert.throws(() => { missing.api.enabled = false; }, /getPedBoneCoords.*unavailable/);
    assert.equal(missing.component.frame(), undefined);
    assert.equal(missing.changes, 0);
});

test('nametags processing toggles and disposal release their render demand without retaining players', () => {
    const f = fixture();
    f.player(1);
    f.api.enabled = true;
    f.component.frame();
    const textCount = f.texts.length;
    f.api.returnRenderNametags = false;
    assert.equal(f.component.active, false);
    assert.equal(f.component.frame(), undefined);
    assert.equal(f.texts.length, textCount);
    f.mint.Player.all = [f.mint.Player.local];
    f.api.returnRenderNametags = true;
    assert.equal(f.component.active, true);
    assert.deepEqual(f.component.frame(), []);
    f.player(2);
    assert.equal(f.component.frame().length, 1, 'reenabling sees the current pool rather than a stale subscription snapshot');
    f.api.enabled = false;
    assert.equal(f.component.active, false);
    assert.equal(f.component.frame().length, 1);
    assert.equal(f.changes, 4);
    f.component.dispose();
    assert.equal(f.component.frame(), undefined);
    assert.throws(() => { f.api.enabled = true; }, /disposed/);
    assert.throws(() => f.api.set({}), /disposed/);
});

for (const distance of [15, 25]) test(`nametags read one position per candidate at ${distance}m`, () => {
    const f = fixture();
    f.api.enabled = false;
    f.api.maxDistance = distance;
    const edge = f.player(1, { pos: { x: 1 + distance, y: 2, z: 3 } });
    f.player(2, { pos: { x: 1 + distance + 0.01, y: 2, z: 3 } });
    const reads = f.mint.Player.all.map(() => 0);
    f.mint.Player.all.forEach((host, index) => {
        const pos = host.pos;
        Object.defineProperty(host, 'pos', { get() { reads[index]++; return pos; } });
    });
    assert.deepEqual(f.component.frame(), [[f.entities.wrap(edge), 0.1, 0.25, distance ** 2]]);
    assert.deepEqual(reads, [1, 1, 1]);
    assert.deepEqual(f.bones, [1]);
});

test('nametags maxDistance culls far players before spending native calls', () => {
    const f = fixture();
    const near = f.player(1);
    f.player(2, { pos: { x: 104, y: 2, z: 3 } });
    f.api.enabled = false;
    f.api.maxDistance = 100;
    assert.deepEqual(f.component.frame(), [[f.entities.wrap(near), 0.1, 0.25, 25]]);
    assert.deepEqual(f.bones, [1], 'far players never reach bone or projection natives');
    for (const invalid of [-1, NaN, Infinity, '100', [100]]) {
        assert.throws(() => { f.api.maxDistance = invalid; }, TypeError);
    }
    assert.equal(f.api.maxDistance, 100, 'rejected assignments leave the limit untouched');
    f.api.maxDistance = null;
    assert.equal(f.api.maxDistance, Infinity, 'null disables the limit');
    f.bones.length = 0;
    assert.equal(f.component.frame().length, 2);
    assert.deepEqual(f.bones, [1, 2]);
});

test('nametags exclude malformed projection and entities invalidated while resolving their head', () => {
    const f = fixture();
    const host = f.player(1);
    f.api.enabled = false;
    f.natives.getPedBoneCoords = () => ({ x: Infinity, y: 0, z: 0 });
    assert.deepEqual(f.component.frame(), []);
    f.natives.getPedBoneCoords = () => ({ x: 0.1, y: 0.2, z: 0.3 });
    for (const projection of [[false, 0.5, 0.5], [true, NaN, 0.5], [true, 0.5, -0.1]]) {
        f.natives.getScreenCoordFromWorldCoord = () => projection;
        assert.deepEqual(f.component.frame(), []);
    }
    f.natives.getScreenCoordFromWorldCoord = () => { host.valid = false; return [true, 0.5, 0.5]; };
    assert.deepEqual(f.component.frame(), []);
});
