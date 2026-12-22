import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createEntities } from './entities.js';
import { nativeMap } from './native-map.generated.js';
import { Vector3 } from './shared.js';
import installClothesOffsets from './optional/clothes/index.cjs';
import { migrateClothes, prepareClothes } from './optional/clothes/prepare.mjs';

const catalogue = new Map(Object.values(nativeMap).map(([name, , args]) => [name, args.length]));

function fixture(options = {}) {
    const peds = [], logs = [], errors = [], calls = [];
    let handler, now = 0;
    class BaseObject {
        valid = true;
        scriptID = 0;
        dimension = 8;
        pos = { x: 42, y: 13, z: 20 };
    }
    class Player extends BaseObject {
        scriptID = 99;
        get model() { return 123; }
        set model(value) { assert.fail('Unexpected player model change to ' + value); }
    }
    const player = Player.local = new Player();
    class LocalPed extends BaseObject {
        constructor(model, dimension, pos) {
            super();
            assert.ok(peds.every(ped => !ped.valid), 'use one temporary ped at a time');
            this.model = model;
            this.dimension = dimension;
            this.pos = pos;
            peds.push(this);
        }
        destroy() {
            assert.ok(this.valid);
            this.valid = false;
        }
    }
    const entities = createEntities({ BaseObject, Player, LocalPed }, 'client', {
        native(name, handle, ...args) {
            assert.equal(args.length + 1, catalogue.get(name), name);
            const ped = peds.at(-1);
            assert.ok(handle > 0 && ped.valid && handle === ped.scriptID && handle !== player.scriptID);
            calls.push([name, handle, ...args]);
            if (name === 'getEntityModel') return options.wrongModel ? 0 : ped.model;
            if (name === 'getNumberOfPedDrawableVariations') return handle * 100 + args[0];
            if (name === 'getNumberOfPedPropDrawableVariations') {
                if (options.failProps && peds.length === 2) throw new Error('prop failed');
                return handle * 1000 + args[0];
            }
        },
    });
    const mp = {
        ...entities.pools, Vector3,
        events: { add(name, fn) { assert.equal(name, 'clothes.getOffsets'); handler = fn; } },
        console: { logInfo: (...args) => logs.push(args), logError: msg => errors.push(msg) },
        game: {
            joaat: name => ({ mp_m_freemode_01: 1885233650, mp_f_freemode_01: 2627665880 })[name],
            async waitAsync(ms) {
                assert.equal(ms, 0);
                now += 5000;
                if (options.changeDimension) player.dimension++;
                if (!options.timeout) peds.at(-1).scriptID = peds.length;
            },
        },
    };
    // Exercise the exact embedded function with a deterministic timeout clock.
    const install = runInNewContext('(' + installClothesOffsets.toString() + ')', { Date: { now: () => now } });
    install(mp);
    return { handler, player, peds, logs, errors, calls, options };
}

test('clothes.getOffsets measures male and female sequentially on local peds through bridge methods', async () => {
    const { handler, peds, player, calls, logs, errors } = fixture();
    await Promise.all([handler(), handler()]);
    assert.deepEqual(errors, []);
    assert.equal(player.model, 123);
    assert.deepEqual(peds.map(ped => ped.model), [1885233650, 2627665880]);
    assert.ok(peds.every(ped => !ped.valid && ped.dimension === 8 && ped.pos.z === 15));
    assert.equal(calls.filter(([name]) => name === 'getNumberOfPedDrawableVariations').length, 24);
    assert.deepEqual(calls.filter(([name]) => name === 'getNumberOfPedPropDrawableVariations')
        .map(([, , index]) => index), [0, 1, 2, 6, 7, 0, 1, 2, 6, 7]);
    assert.equal(logs.length, 36);
    assert.deepEqual(logs[0], ['MALE::', true]);
    assert.deepEqual(logs[1], ['{ ClothesCategory.ClothesType.Head , 100,', true]);
    assert.deepEqual(logs[18], ['FEMALE::', true]);
    assert.deepEqual(logs[35], ['{ ClothesCategory.ClothesType.Bracelets , 2007,', true]);
});

test('clothes.getOffsets cleans up invalid models, failures and timeouts without logging partial tables', async () => {
    for (const cause of ['wrongModel', 'failProps', 'changeDimension', 'timeout']) {
        const { handler, errors, logs, peds, options } = fixture({ [cause]: true });
        await handler();
        assert.equal(errors.length, 1, cause);
        assert.deepEqual(logs, []);
        assert.ok(peds.length && peds.every(ped => !ped.valid));
        options[cause] = false;
        await handler();
        assert.equal(logs.length, 36, cause);
    }
    const { handler, player, peds } = fixture();
    player.valid = false;
    await handler();
    assert.equal(peds.length, 0);
});

test('clothes migration rejects edited, shadowed and ambiguous handlers and unrelated file paths', async () => {
    const other = 'mp.events.add("clothes.getOffsets", () => { mp.game.wait(500); });';
    assert.throws(() => migrateClothes(other), /Unrecognized/);
    assert.throws(() => migrateClothes(other.repeat(2)), /exactly one/);
    assert.throws(() => migrateClothes('const mp = {}; ' + other), /Ambiguous/);
    assert.throws(() => migrateClothes('mp.game.wait(500);'), /exactly one/);
    await assert.rejects(prepareClothes('client_packages/main.js'), /resource copy/);
});

// Read-only compatibility check against a separately supplied copy. No mod code is executed.
const samples = process.env.MINT_CLOTHES_SAMPLES;
if (samples) test('real source and bundle accept only the recognized clothes command', async () => {
    for (const file of ['index.js', 'main.js']) {
        const path = join(samples, file);
        await prepareClothes(path);
        const source = await readFile(path, 'utf8');
        const migrated = migrateClothes(source);
        assert.ok(migrated.includes('function installClothesOffsets('));
        assert.ok(!migrated.includes('mp.game.wait(500)'));
        assert.ok(!/mp\.players\.local\.model\s*=(?!=)/u.test(migrated));
        assert.throws(() => migrateClothes(source.replace('mp.game.wait(500)', 'mp.game.wait(501)')), /Unrecognized/);
        assert.throws(() => migrateClothes(migrated), /already installed/);
        assert.equal(await readFile(path, 'utf8'), source);
    }
});
