import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inspectProject } from './inspect-project.mjs';

test('user-declared registration aliases expose subscriptions without treating mod functions as bridge APIs', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-alias-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            gm.events.add("explosion", fn);
            gm.events.add(name, fn);
            myEvent({ test() {} });
            mp._events.add(variable, fn);
        `);
        assert.equal(inspectProject(root, { side: 'client' }).events.length, 0);
        const report = inspectProject(root, { side: 'client', eventAliases: ['gm.events.add', 'myEvent'] });
        assert.deepEqual(report.events.map(e => e.name), ['explosion', 'test']);
        assert.deepEqual(report.migrationWarnings.map(e => e.mode), ['stub']);
        assert.deepEqual(report.dynamicCalls.map(e => e.callee), ['gm.events.add', 'mp._events.add']);
        assert.throws(() => inspectProject(root, { eventAliases: ['call()'] }), /alias/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('inspection follows the client event alias and recognises short native forms and damage stubs', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-compat-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp._events.add('incomingDamage', () => {});
            mp.game.invoke('0x32CA01C3', 'foo', 'text');
            mp.game.invoke('0x3882114BDE571AD4', 10, true);
            mp.game.weapon.cancelCurrentDamageEvent();
        `);
        const report = inspectProject(root, { side: 'client' });
        assert.deepEqual(report.unsupportedCalls, []);
        assert.deepEqual(report.nativeSignatures.map(x => x.native), ['addTextEntry', 'setEntityInvincible']);
        assert.deepEqual(report.migrationWarnings.map(x => x.mode), ['notification', 'stub']);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('game migration checks distinguish local effects and explicit network requests', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-game-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp.game.vehicle.createVehicle(model, 1, 2, 3, 4, false, true);
            mp.game.vehicle.createVehicle(model, 1, 2, 3, 4, true, false);
            mp.game.vehicle.createVehicle(model, ...coords, 1, 2, 3, true);
            mp.game.ped.addScenarioBlockingArea(0, 1, 2, 3, 4, 5, 1);
            mp.game.graphics.startParticleFxLoopedOnEntity2(...args);
            mp.game.graphics.startParticleFxLoopedOnEntity(...args);
            mp.game.object.createPortablePickup2(...args);
            mp.game.ui.setMultiplayerHudCash(50, 100);
            function local(mp) { mp.game.ui.setMultiplayerHudCash(50, 100); }
        `);
        const warnings = inspectProject(root, { side: 'client' }).migrationWarnings;
        assert.deepEqual(warnings.map(w => [w.line, w.operation ?? w.mode]), [
            [3, 'stub'], [5, 'local-scenario'], [6, 'local-effect'], [8, 'stub'], [9, 'stub'],
        ]);
        assert.deepEqual(inspectProject(root, { side: 'server' }).migrationWarnings, []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('migration checks distinguish world, local pickups, voice and capture with lexical shadowing', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-world-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp.world.trafficLights.locked = true;
            const state = mp.world.trafficLights.state;
            mp.pickups.new(1, pos);
            mp.gui.takeScreenshot('hidden.jpg', 0, 90, 12);
            mp.voiceChat.minVad = 1;
            mp.voiceChat.getPreprocessingParam(7);
            mp.voiceChat.cleanupAndReload(true, true, true);
            mp.voiceChat.cleanupAndReload(false, true, true);
            mp.voiceChat.cleanupAndReload();
            mp.voiceChat.cleanupAndReload(...options);
            function shadow(mp) { mp.voiceChat.minVad = 0; mp.world.trafficLights.state = 4; mp.pickups.new(1, pos); }
        `);
        const client = inspectProject(root, { side: 'client' }).migrationWarnings;
        assert.deepEqual(client.map(item => item.operation ?? item.callee),
            ['mp.pickups.new', 'screenshot', 'mp.voiceChat.minVad', 'mp.voiceChat.getPreprocessingParam', 'voice-reload', 'voice-reload']);
        assert.match(client[1].message, /Screen Capture.*Compression/);
        assert.doesNotMatch(JSON.stringify(client), /hidden\.jpg/);
        assert.deepEqual(inspectProject(root, { side: 'server' }).migrationWarnings.map(item => item.callee),
            ['mp.world.trafficLights.locked', 'mp.world.trafficLights.state']);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('inspection separates direct names, signature checks, unsupported contracts and runtime expressions', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-inspect-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp.game.wait(0);
            mp.game.invoke('0x34E82F05DF2974F5', 0, 1, 2, [0], y);
            mp.game.invokeString('0x34E82F05DF2974F5', 0, 1, 2, [0], y);
            mp.game.invoke(0x34E82F05DF2974F5n, 0, 1, 2, 0, []);
            mp.game.invoke('0x6B9BBD38AB0796DF', 0);
            mp.game.invoke('0x0000000000000000');
            mp.game.invoke('PRIVATE_LITERAL');
            mp.game.invoke(key);
            mp.game.invoke('0x34E82F05DF2974F5', ...args);
            mp.game.invoke(\`0x9CD27B0045628463\`);
            mp.game.invoke(\`0x9CD27B0045628463\`, unexpected);
            mp.game.invoke(\`0x\${PRIVATE_LITERAL}\`);
            mp.events.callRemote(eventName);
            mp.game[method]();
            mp.custom.extension();
        `);
        const report = inspectProject(root);
        assert.deepEqual(report.unsupportedCalls.map(item => item.reason), [
            'synchronous-wait', 'native-result', 'native-output-reference', 'native-arity',
            'native-outside-allowlist', 'invalid-native-hash', 'native-arity',
        ]);
        assert.deepEqual(report.dynamicCalls.map(item => item.reason),
            ['native-hash', 'native-spread', 'native-hash', 'event-name', 'computed-method']);
        assert.equal(report.nativeSignatures.length, 2);
        assert.equal(report.nativeSignatures[1].native, 'getGameTimer');
        assert.equal(report.nativeSignatures[0].native, 'getScreenCoordFromWorldCoord');
        assert.deepEqual(report.nativeSignatures[0].references, [4, 5]);
        assert.equal(report.mpCalls.find(call => call.name === 'mp.custom.extension').count, 1);
        assert.equal(JSON.stringify(report).includes('PRIVATE_LITERAL'), false);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('warning-only methods and possible double damage are separate from unsupported calls', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-migration-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp.events.add('incomingDamage', damage);
            function damage(a, b, target) {
                target.applyDamageTo(5);
                target.health -= 5;
                mp.events.callRemote('private:damage', 'do not export');
            }
            const direct = () => mp.players.local.armour--;
            mp.events.add({ incomingDamage: direct, explosion: () => {} });
            mp.events.add('custom', () => mp.players.local.applyDamageTo(5));
            const car = mp.vehicles.atRemoteId(3);
            car.explode();
            mp.game.vehicle.explode(3, true, false);
            mp.game.network.explodeVehicle(3, true, false);
            mp.game.vehicle.setTimedExplosion(3, 4, true);
            mp.game.invoke('0xba71116adf5b514c', 3, 0, 1);
            mp.game.invoke(0x786A4EB67B01BF0Bn, 3, 0);
            mp.game.invoke('0xBA71116ADF5B514C', 3);
        `);
        const result = inspectProject(root, { side: 'client' });
        assert.deepEqual(result.unsupportedCalls.map(x => x.reason), ['native-arity']);
        assert.equal(result.nativeSignatures.length, 0);
        const warnings = result.migrationWarnings;
        assert.equal(warnings.filter(w => w.mode === 'notification').length, 2);
        assert.deepEqual(warnings.filter(w => w.mode === 'review').map(w => w.operation),
            ['applyDamageTo', 'health-write', 'remote-event', 'armour-write']);
        assert.equal(warnings.filter(w => w.mode === 'stub').length, 7);
        assert.ok(warnings.every(w => w.file === 'index.js' && w.line > 0 && w.column > 0 && w.message));
        assert.doesNotMatch(JSON.stringify(warnings), /private:damage|do not export/);
        assert.deepEqual(inspectProject(root, { side: 'server' }).migrationWarnings, []);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('explicit inspection side checks literal and object event registrations with runtime rules', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-side-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp.events.add('playerWeaponShot', onShot);
            mp.events.add({ playerDamage: onDamage, ['outgoingDamage']: beforeShot, 'custom:tick': update,
                [dynamicName]: update, ...extra });
            mp.events.add('incomingDamage', unsupported);
            mp.events.addLocal('playerWeaponImpact', onImpact);
        `);
        assert.equal(inspectProject(root).unsupportedCalls.length, 0);
        const rejected = side => {
            const result = inspectProject(root, { side });
            assert.equal(result.side, side);
            assert.equal(result.dynamicCalls.filter(x => x.reason === 'event-name').length, 2);
            assert.ok(result.unsupportedCalls.every(x => x.reason === 'unsupported-event' &&
                x.side === side && x.message.includes(x.event) && x.line > 0 && x.column > 0));
            return result.unsupportedCalls.map(it => it.event);
        };
        assert.deepEqual(rejected('client'), []);
        assert.deepEqual(inspectProject(root, { side: 'client' }).migrationWarnings.map(it => [it.event, it.mode]),
            [['playerDamage', 'stub'], ['incomingDamage', 'notification']]);
        assert.deepEqual(rejected('server'), ['playerWeaponShot', 'outgoingDamage', 'incomingDamage', 'playerWeaponImpact']);
        assert.deepEqual(rejected('cef'), ['playerWeaponShot', 'playerDamage', 'outgoingDamage', 'incomingDamage']);
        assert.throws(() => inspectProject(root, { side: 'invalid' }), /side/);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('raycast reviews distinguish exclusions from masks, radius and async timeout', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-raycasts-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            mp.raycasting.testPointToPoint(a, b, [1, 16]);
            mp.raycasting.testCapsuleAsync(a, b, 0.5, [0, null, 912345, 912345, 2], -1, 50);
            mp.raycasting.testCapsule(a, b, 0.5, null, 1, 16);
            mp.raycasting.testPointToPointAsync(a, b, null, [1, 16], 50, 912345);
            mp.raycasting.testPointToPoint(a, b, [0, null, 5, 5], [1, 16]);
            mp.raycasting.testPointToPointAsync(a, b, null, [1, 16], 50);
            mp.raycasting.testCapsule(a, b, 0.5, null, [1, 16]);
            mp.raycasting.testCapsuleAsync(a, b, 0.5, [5], [1, 16], 50);
            mp.raycasting.testPointToPoint(a, b, [1, 16, other]);
            mp.raycasting.testPointToPoint(a, b, [1, 16, ...handles]);
            mp.raycasting.testPointToPoint(...args, b, [1, 16]);
            function unrelated(mp) { mp.raycasting.testPointToPoint(a, b, [1, 16]); }
        `);
        const report = inspectProject(root, { side: 'client' });
        assert.deepEqual(report.unsupportedCalls, []);
        assert.deepEqual(report.migrationWarnings.map(w => [w.line, w.operation]), [
            [2, 'raycast-ignore'], [3, 'raycast-ignore'], [4, 'raycast-arity'], [5, 'raycast-arity'],
        ]);
        assert.match(report.migrationWarnings[0].message, /Argument 3.*argument 4/);
        assert.match(report.migrationWarnings[1].message, /Argument 4.*argument 5/);
        assert.doesNotMatch(JSON.stringify(report.migrationWarnings), /912345/);
        assert.deepEqual(inspectProject(root, { side: 'server' }).migrationWarnings, []);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('entity migration reviews require a known receiver and the matching side', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-entity-review-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            const PRIVATE_PLAYER = mp.players.local;
            PRIVATE_PLAYER.setHeadOverlay(1, style, 100, 0, 0);
            mp.peds.atRemoteId(8).setHeadOverlay(1, 2, -0.5);
            PRIVATE_PLAYER.setHeadOverlay(1, 2, 0);
            PRIVATE_PLAYER.setHeadOverlay(1, 2, 1);
            PRIVATE_PLAYER.setHeadOverlay(1, 2, strength);
            PRIVATE_PLAYER.setHeadOverlay(...args, 2, 100);
            const text = mp.labels.new('PRIVATE_TEXT', pos, { drawDistance: 30 });
            text.drawDistance = 912345;
            global.route = mp.blips.new(1, pos);
            global.route.model = 912345;
            global.route.sprite = 5;
            function unrelated(player, label, blip) {
                player.setHeadOverlay(1, 2, 100);
                label.drawDistance = 5;
                global.item = blip;
                global.item.model = 5;
            }
            function shadow(mp) { mp.players.local.setHeadOverlay(1, 2, 100); }
        `);
        for (const [side, expected] of [
            ['client', ['player.setHeadOverlay', 'ped.setHeadOverlay']],
            ['server', ['label.drawDistance', 'blip.model']],
            ['cef', []], [undefined, []],
        ]) {
            const report = inspectProject(root, { side });
            assert.deepEqual(report.unsupportedCalls, []);
            assert.deepEqual(report.migrationWarnings.map(w => w.callee), expected);
            assert.ok(report.migrationWarnings.every(w => w.mode === 'review' && w.message));
            assert.doesNotMatch(JSON.stringify(report.migrationWarnings), /PRIVATE_|912345/);
        }
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('project inventory tracks typed receivers, writes and extensions without making name hints fatal', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-members-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            const checkpoint = mp.blips.new(1, somePosition);
            let alias = checkpoint;
            alias?.setRoute(true);
            alias = mp.vehicles.at(12);
            alias.setTyreBurst(1);
            alias.ours = () => 'PRIVATE_VALUE';
            { const alias = {}; alias.other(); }
            alias.ours();
            mp.players.local.vehicle.isSeatFree(-1);
            mp.players.local[unknown]();
            mp.game.vehicle.defaultEngineBehaviour = false;
            mp.game.vehicle.setTyreBurst(1, 2, false, 10);
            mp.events.add({
              playerWeaponShot() {},
            });
            function test(player) { player.removeFromVehicle(); }
            function update(animal, zombie) { animal.taskCombat(12, 0, 16); zombie.taskWanderStandard(1, 10); }
            { const npc = {}; npc.custom(); }
        `);
        const result = inspectProject(root);
        assert.deepEqual(result.entityCalls.map(it => [it.name, it.locations[0].basis]), [
            ['blip.setRoute', 'pool'], ['ped.taskCombat', 'name'], ['ped.taskWanderStandard', 'name'],
            ['player.removeFromVehicle', 'name'], ['vehicle.isSeatFree', 'local'],
            ['vehicle.ours', 'pool'], ['vehicle.setTyreBurst', 'pool'],
        ]);
        assert.deepEqual(result.propertyWrites.map(it => it.name), ['mp.game.vehicle.defaultEngineBehaviour', 'vehicle.ours']);
        assert.equal(result.propertyWrites[1].locations[0].extension, true);
        assert.equal(result.events[0].locations[0].line, 15);
        assert.ok(result.dynamicCalls.some(it => it.reason === 'computed-entity-method'));
        assert.equal(result.unsupportedCalls.length, 0);
        assert.equal(JSON.stringify(result).includes('PRIVATE_VALUE'), false);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('field hints survive lifecycle resets but stay local to the module and class', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-fields-')));
    try {
        writeFileSync(join(root, 'index.js'), `
            function fly() { mp.airdrop.pilot?.taskPlaneMission(); }
            function create() {
                mp.airdrop.pilot = mp.peds.new(123);
                global.route = mp.blips.new(1);
            }
            function cleanup() { mp.airdrop.pilot = null; global.route = undefined; }
            const markerAlias = global.route;
            markerAlias.setRoute(true);
            function other(global) { global.route.unknown(); }
            mp.shared = mp.peds.new(456);
            mp.shared = mp.players.local;
            mp.shared.ambiguous();
            class Animal {
                run() { setTimeout(() => this.actor.taskCombat(), 10); }
                init() { this.actor = mp.peds.newValid(123); }
                static log() { this.actor.unrelated(); }
                f() { function nested() { this.actor.unrelated(); } }
            }
            class Prop {
                init() { this.actor = mp.objects.atRemoteId(1); }
                run() { this.actor.playAnim(); }
            }
            class Driver {
                actor = mp.vehicles.at(1);
                #actor = mp.peds.at(2);
                static display = () => this.actor.unrelated();
                static { this.actor.unrelated(); }
                act() { this.actor.getModel(); this.#actor.taskEnterVehicle(); }
                init() {
                    let assigned;
                    assigned = mp.objects.newWeak(42);
                    this.prop = assigned;
                }
                turn() { this.prop.setHeading(60); }
            }
        `);
        writeFileSync(join(root, 'other.js'), 'mp.airdrop.pilot.unknown(); global.route.unknown();');
        const result = inspectProject(root);
        assert.deepEqual(result.entityCalls.map(it => it.name), [
            'blip.setRoute', 'object.playAnim', 'object.setHeading', 'ped.taskCombat', 'ped.taskEnterVehicle',
            'ped.taskPlaneMission', 'vehicle.getModel',
        ]);
        assert.ok(result.entityCalls.every(it => it.locations[0].basis === 'member'));
        assert.equal(result.unsupportedCalls.length, 0);
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});

test('project inspection reads modules without executing code or exposing config values', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mint-rage-inspect-')));
    try {
        for (const directory of ['admin', 'base', 'node_modules/trap']) mkdirSync(join(root, directory), { recursive: true });
        const marker = join(root, 'executed');
        const trap = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');`;
        writeFileSync(join(root, 'node_modules/trap/index.js'), trap);
        writeFileSync(join(root, 'admin/index.js'), `${trap}
            require('trap'); require('absent-mint-fixture'); require('./helper');
            call('startup');
            mp.config.secret = 'DO_NOT_REPORT_CONFIG_VALUE';
            mp.events.add({ playerJoin() {}, ['custom.event']() {} });
            mp.players.forEach(() => call('deferred'));
            mp.custom.extension();
        `);
        writeFileSync(join(root, 'admin/helper.js'), 'module.exports = 1;');
        writeFileSync(join(root, 'base/index.js'), "mp.events.add('playerQuit', () => {});");
        writeFileSync(join(root, 'admin/esm.mjs'), "import './helper.js'; throw new Error('must never run');");
        writeFileSync(join(root, 'broken.js'), 'const secret = ;');
        const report = inspectProject(root);
        assert.equal(existsSync(marker), false);
        assert.equal(report.scannedJavaScript, 5);
        assert.equal(report.parsedJavaScript, 4);
        assert.deepEqual(report.entries, ['admin/index.js', 'base/index.js']);
        assert.deepEqual(report.configKeys, ['secret']);
        assert.equal(JSON.stringify(report).includes('DO_NOT_REPORT_CONFIG_VALUE'), false);
        assert.deepEqual(report.syntaxErrors.map(item => item.file), ['broken.js']);
        assert.equal(report.dependencies.find(item => item.request === 'trap').status, 'resolved');
        assert.equal(report.dependencies.find(item => item.request === 'absent-mint-fixture').status, 'unresolved');
        assert.equal(report.dependencies.find(item => item.request === './helper').status, 'resolved');
        assert.equal(report.dependencies.find(item => item.request === './helper.js').status, 'resolved');
        assert.deepEqual(report.events.map(item => item.name), ['custom.event', 'playerJoin', 'playerQuit']);
        assert.equal(report.mpCalls.find(item => item.name === 'mp.custom.extension').count, 1);
        assert.equal(report.startupHazards[0].topLevelCallsBeforeBase.length, 1);
        assert.equal(report.topLevelCalls.length, 1);
        writeFileSync(join(root, 'index.js'), 'throw new Error("must never run");');
        assert.deepEqual(inspectProject(root).entries, ['index.js']);
        assert.equal(readFileSync(join(root, 'admin/helper.js'), 'utf8'), 'module.exports = 1;');
    } finally {
        assert.equal(dirname(root), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
    }
});
