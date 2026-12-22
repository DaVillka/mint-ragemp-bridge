import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createClientBridge } from './client.js';
import { createCefBootstrap } from './prepare-cef.mjs';

test('client RPC detection and extracted registration share events, restrictions and teardown', t => {
    const { mp, warnings } = fixture(t, {}, { clientJoaat: false });
    const detect = api => api.joaat ? 'server' : api.game?.joaat ? 'client' : api.trigger ? 'cef' : undefined;
    assert.equal(detect(mp), 'client');
    assert.equal('joaat' in mp, false);
    assert.equal(typeof fixture(t).mp.joaat, 'function');
    const { add, remove } = mp._events;
    const values = [];
    const listener = x => values.push(x);
    add('from-package', listener);
    mp.events.call('from-package', 42);
    remove('from-package', listener);
    mp.events.call('from-package', 43);
    assert.deepEqual(values, [42]);
    add('explosion', listener);
    assert.ok(warnings.some(line => line.includes('explosion')));
    assert.throws(() => add('mint:ragemp:ready', listener), /reserved/);
    mp.dispose();
    assert.throws(() => add('after-stop', listener), /disposed/);
});

test('typing state belongs to a marked local chat and releases only its own focus and controls', t => {
    const f = fixture(t);
    const { gui, browsers, players } = f.mp;
    const controls = [];
    f.mint.toggleGameControls = value => controls.push(value);
    const browser = browsers.new('package://chat/index.html');
    const view = f.views.at(-1);
    view.focus = () => { view.focused = true; };
    view.unfocus = () => { view.focused = false; };
    const wire = 'mint:ragemp:browser:';
    const typing = active => f.viewEvent(view, wire + 'typing', active);
    f.viewEvent(view, wire + 'ready', 'first');
    typing(true);
    assert.equal(players.local.isTypingInTextChat, false);
    browser.markAsChat();
    typing(true);
    typing(true);
    assert.deepEqual(controls, [false]);
    assert.equal(players.local.isTypingInTextChat, true);
    assert.equal(view.focused, true);
    f.viewEvent(view, 'loadStart');
    assert.equal(view.focused, false);
    assert.equal(players.local.isTypingInTextChat, false);
    f.viewEvent(view, wire + 'ready', 'second');
    view.focused = true;
    typing(true);
    gui.chat.show(false);
    assert.equal(view.focused, true);
    gui.chat.show(true);
    typing(true);
    browser.destroy();
    assert.equal(players.local.isTypingInTextChat, false);
    assert.deepEqual(controls, [false, true, false, true, false, true]);
});

test('screenshot browser waits for the capture and the matching image load', async t => {
    const f = fixture(t);
    const ready = [], failed = [], sent = [];
    f.mp.events.add('browserDomReady', browser => ready.push(browser));
    f.mp.events.add('browserLoadingFailed', browser => failed.push(browser));
    const url = 'http://screenshots/photo.jpg';
    const wire = 'mint:ragemp:image:';
    const start = () => {
        const capture = Promise.withResolvers();
        f.mint.takeWebViewScreenshot = () => capture.promise;
        const pending = f.mp.gui.takeScreenshot('photo.jpg', 0, 90, 0);
        const browser = f.mp.browsers.new(url);
        const view = f.views.at(-1);
        assert.equal(browser.url, url);
        assert.equal(view.url, 'http://resource/screenshot/index.html');
        assert.throws(() => browser.markAsChat(), /local/);
        view.emit = (...args) => sent.push(args);
        f.viewEvent(view, wire + 'open');
        return { capture, pending, browser, view };
    };
    const first = start();
    assert.deepEqual(sent, []);
    first.capture.resolve(url);
    await first.pending;
    assert.deepEqual(sent, [[wire + 'show', 1, url]]);
    f.viewEvent(first.view, wire + 'result', 999, true);
    assert.deepEqual(ready, []);
    for (let i = 0; i < 2; i++) f.viewEvent(first.view, wire + 'result', 1, true);
    assert.deepEqual(ready, [first.browser]);
    const denied = start();
    denied.capture.reject(new Error('denied'));
    await assert.rejects(denied.pending, /denied/);
    assert.deepEqual(failed, [denied.browser]);
    for (const cancel of [b => b.destroy(), b => { b.url = 'package://next.html'; }]) {
        const later = start();
        cancel(later.browser);
        later.capture.resolve(url);
        await later.pending;
    }
    assert.equal(sent.length, 1);
});

test('only an exact browser page mapping selects the packaged page', t => {
    const url = 'https://audio.example/test';
    const f = fixture(t, {}, { packageRoot: 'p', browserPages: { [url]: 'ui/audio.html' } });
    const browser = f.mp.browsers.new(url);
    assert.equal(browser.url, 'http://resource/p/ui/audio.html');
    browser.url = url + '?test';
    assert.equal(browser.url, url + '?test');
    assert.throws(() => browser.markAsChat(), /local/);
});

function fixture(t, natives = {}, options = {}) {
    const local = new Map();
    const remote = new Map();
    const ticks = new Map();
    const timers = new Map();
    const sent = [];
    const errors = [];
    const warnings = [];
    const views = [];
    const rays = [];
    let timerId = 0;
    let cursorVisible = false;
    const add = (map, name, callback) => {
        if (typeof name === 'function') [name, callback] = ['*', name];
        if (!map.has(name)) map.set(name, new Set());
        map.get(name).add(callback);
    };
    const remove = (map, name, callback) => {
        if (typeof name === 'function') [name, callback] = ['*', name];
        map.get(name)?.delete(callback);
    };
    const dispatch = (map, name, ...args) => {
        for (const callback of [...map.get(name) ?? []]) callback(...args);
        for (const callback of [...map.get('*') ?? []]) callback(name, ...args);
    };
    class BaseObject { valid = true; destroy() { this.valid = false; } }
    class Player extends BaseObject {
        static all = [];
        static streamedIn = [];
        constructor(id) { super(); this.id = id + 100; this.remoteID = id; }
        get name() { if (!this.valid) throw new Error('stale host state'); return `Player ${this.remoteID}`; }
        pos = { x: 0, y: 0, z: 0 };
        rot = { x: 0, y: 0, z: 0 };
        scriptID = 1000;
        isDead = false;
        isLeavingVehicle = false;
        vehicle = null;
        seat = 1;
        health = 100;
    }
    Player.local = new Player(17);
    Player.all.push(Player.local);
    class Vehicle extends BaseObject { static all = []; id = 7; remoteID = 701; scriptID = 2000; }
    class WorldObject extends BaseObject { static all = []; id = 8; remoteID = 702; scriptID = 2001; }
    class PointBlip extends BaseObject {
        static all = [];
        visible = true;
        sprite = 0;
        constructor(x, y, z) { super(); this.pos = { x, y, z }; PointBlip.all.push(this); }
    }
    class TextLabel extends BaseObject {
        static all = [];
        meta = new Map();
        visible = true;
        isStreamedIn = true;
        constructor(...args) { super(); this.pos = args[4]; TextLabel.all.push(this); }
        getMeta(key) { return this.meta.get(key); }
        setMeta(key, value) { this.meta.set(key, value); }
        hideThisFrame() { throw new Error('Diagnostic mode must not hide label frames'); }
    }
    class WebView extends BaseObject {
        constructor(url) { super(); this.url = url; this.events = new Map(); views.push(this); }
        on(name, callback) { add(this.events, name, callback); }
        off(name, callback) { remove(this.events, name, callback); }
        emit() {}
        destroy() { this.valid = false; }
    }
    const mint = {
        BaseObject, Player, Vehicle, Object: WorldObject, PointBlip, TextLabel, WebView,
        on: (name, callback) => add(local, name, callback), off: (name, callback) => remove(local, name, callback),
        onServer: (name, callback) => add(remote, name, callback), offServer: (name, callback) => remove(remote, name, callback),
        emitServer: (...args) => sent.push(args),
        everyTick: callback => { ticks.set(++timerId, callback); return timerId; }, clearEveryTick: id => ticks.delete(id),
        setTimeout: callback => { timers.set(++timerId, callback); return timerId; }, clearTimeout: id => timers.delete(id),
        isCursorVisible: () => cursorVisible,
        getCursorPos: normalized => normalized ? { x: 0.25, y: 0.5 } : { x: 100, y: 200 },
        showCursor: value => { cursorVisible = value; }, toggleGameControls() {},
        raycastFromScreen: (x, y) => new Promise((resolve, reject) => rays.push({ x, y, resolve, reject })),
        logError: value => errors.push(value),
        logWarning: value => warnings.push(value),
    };
    const mp = createClientBridge(mint, natives, options);
    t.after(() => {
        mp.dispose();
        assert.equal(ticks.size, 0);
        assert.equal(timers.size, 0);
        assert.ok([...local.values(), ...remote.values()].every(handlers => handlers.size === 0));
    });
    return { mp, mint, sent, errors, warnings, views, rays, ticks, Player, Vehicle,
        listenerCount: name => local.get(name)?.size ?? 0,
        decide: (name, ...args) => [...local.get(name) ?? []].map(handler => handler(...args)),
        emit: (name, ...args) => dispatch(local, name, ...args),
        server: (name, ...args) => dispatch(remote, name, ...args),
        viewEvent: (view, name, ...args) => dispatch(view.events, name, ...args),
        tick: () => { for (const callback of [...ticks.values()]) callback(); },
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('migration warnings skip only known subscriptions and keep batches atomic', t => {
    for (let instance = 0; instance < 2; instance++) {
        const f = fixture(t), events = f.mp.events, called = [];
        f.mint.resourceName = 'sample';
        const before = () => called.push('before'), after = () => called.push('after');
        const ticks = f.ticks.size;
        assert.equal(events.add({ before, meleeActionDamage: before, explosion: before, after }), events);
        assert.equal(events.add('explosion', before).remove('explosion', before), events);
        events.call('before');
        f.server('explosion');
        events.call('after');
        assert.deepEqual(called, ['before', 'after']);
        assert.deepEqual(events.getAllOf('explosion'), []);
        assert.equal(f.listenerCount('explosion'), 0);
        assert.equal(f.ticks.size, ticks);
        assert.equal(f.warnings.length, 2);
        assert.match(f.warnings[0], /client\/sample.*meleeActionDamage.*skipped.*isCritical.*weaponDamage.*client-events.test.mjs:/);
        assert.match(f.warnings[1], /explosion.*mint-server\.on/);
        events.reset();
        events.add('explosion', after);
        assert.equal(f.warnings.length, 2);
        assert.throws(() => events.add({ before, explosion: 1 }), /function/);
        assert.throws(() => events.add({ before, uncaughtException: after }), /resourceError/);
        assert.throws(() => events.add({ before, 'mint:ragemp:hidden': after }), /reserved/);
        assert.throws(() => events.add({ before, outgoingDamage: after }), /getPedBoneIndex/);
        assert.equal(events.has('before'), false);
        events.addDataHandler('explosion', after);
        assert.throws(() => events.call('explosion'), /not supported/);
        assert.throws(() => events.callRemote('explosion'), /not supported/);
        assert.throws(() => events.addProc('explosion', before), /not supported/);
        assert.deepEqual(f.sent, []);
    }
});

test('incomingDamage exposes only actual loss and cannot vote, mutate or spoof the result', async t => {
    const f = fixture(t), { events, players } = f.mp;
    const player = f.Player.local, attacker = new f.Player(2), car = new f.Vehicle(), calls = [];
    f.Player.all.push(attacker);
    f.Vehicle.all.push(car);
    assert.equal(f.listenerCount('localPlayerDamage'), 0);
    const record = (...args) => calls.push(args);
    const before = f.ticks.size;
    events.add({ incomingDamage: () => true, renderTest: () => {} });
    events.add('incomingDamage', () => false).add('incomingDamage', () => 50);
    events.add('incomingDamage', () => { throw new Error('handler threw'); });
    events.add('incomingDamage', async () => { throw new Error('handler rejected'); });
    events.add('incomingDamage', record);
    assert.equal(f.ticks.size, before);
    assert.equal(f.listenerCount('localPlayerDamage'), 1);
    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], /incomingDamage.*after.*weaponDamage/);
    f.server('incomingDamage', attacker, 123, 12, 3);
    for (const [hp, armour] of [[0, 0], [NaN, 3], [1, -1], [0, Infinity]]) {
        f.emit('localPlayerDamage', attacker, 123, hp, armour);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(f.decide('localPlayerDamage', attacker, 123, 12.5, 3), [undefined]);
    assert.equal(player.health, 100);
    assert.deepEqual(calls[0], [players.atRemoteId(2), players.atRemoteId(2), players.local, 123, -1, 15.5]);
    await flush();
    assert.equal(f.errors.length, 2);
    assert.match(f.errors[0], /incomingDamage.*handler threw/);
    assert.match(f.errors[1], /incomingDamage.*handler rejected/);
    f.emit('localPlayerDamage', car, 456, 0, 4);
    assert.deepEqual(calls[1], [f.mp.vehicles.atRemoteId(701), undefined, players.local, 456, -1, 4]);
    attacker.valid = false;
    player.isDead = true;
    f.emit('localPlayerDamage', attacker, 0, 8, 0);
    f.emit('localPlayerDamage', undefined, 0, 3, 0);
    assert.deepEqual(calls[2], [undefined, undefined, players.local, 0, -1, 8]);
    assert.deepEqual(calls[3], [undefined, undefined, players.local, 0, -1, 3]);
    assert.equal(f.warnings.length, 2);
    assert.match(f.warnings[1], /incomingDamage return.*Ignored/);
    events.remove('incomingDamage', record);
    assert.equal(f.listenerCount('localPlayerDamage'), 1);
    events.remove('incomingDamage');
    assert.equal(f.listenerCount('localPlayerDamage'), 0);
    events.add('incomingDamage', record).reset();
    assert.equal(f.listenerCount('localPlayerDamage'), 0);
    events.add('incomingDamage', record);
    f.mp.dispose();
    assert.equal(f.listenerCount('localPlayerDamage'), 0);
});

test('client vehicle explosion stubs cover wrappers, aliases, raw hashes and player.invoke only', t => {
    const natives = [];
    const f = fixture(t, { invoke: (...args) => natives.push(args) });
    const { game } = f.mp;
    const car = new f.Vehicle();
    f.Vehicle.all.push(car);
    const vehicle = f.mp.vehicles.atRemoteId(701);
    assert.ok(vehicle);
    assert.throws(() => game.invoke('0xBA71116ADF5B514C', 123), /expects 3/);
    assert.throws(() => game.invokeFloat('0xBA71116ADF5B514C', 123, true, false), /returns Void/);
    assert.throws(() => game.vehicle.explode(123, 'true', false), /arguments/);
    assert.throws(() => vehicle.explode(1, 4), /arguments/);
    assert.equal(f.warnings.length, 0);
    assert.equal(vehicle.explode(), undefined);
    vehicle.explode(true, false);
    game.vehicle.explode(vehicle, 1, 0);
    game.network.explodeVehicle(123, true, false);
    game.invoke(0xba71116adf5b514cn, 123, 1, 0);
    f.server('mint:ragemp:invoke', '0xba71116adf5b514c', 123, true, false);
    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], /vehicle\.explode.*skipped.*server.*vehicle\.explode\(\)/);
    vehicle.explodeInCutscene(false);
    vehicle.setTimedExplosion(f.mp.players.local, true);
    game.vehicle.explodeInCutscene(123, false);
    game.vehicle.setTimedExplosion(123, 456, true);
    assert.equal(f.warnings.length, 3);
    assert.deepEqual(natives, []);
    assert.deepEqual(f.sent, []);
    game.fire.addExplosion(0, 0, 0, 10, 1, false, true, 1);
    assert.equal(natives.length, 1);
    car.valid = false;
    assert.throws(() => vehicle.explode(), /removed/);
});

test('remote RPC cancellation isolates duplicate names, late results, disconnect and disposal', async t => {
    const f = fixture(t), events = f.mp.events, calls = [];
    f.mint.emitRpc = name => new Promise((resolve, reject) => calls.push({ name, resolve, reject }));
    assert.equal(events.hasPendingRpc(), false);
    assert.throws(() => events.cancelPendingRpc(''), /event name/);
    const a = assert.rejects(events.callRemoteProc('a'), { name: 'AbortError' });
    const b = events.callRemoteProc('b');
    const c = assert.rejects(events.callRemoteProc('a'), { name: 'AbortError' });
    assert.equal(events.hasPendingRpc('a'), true);
    assert.equal(events.cancelPendingRpc('a'), undefined);
    assert.equal(events.hasPendingRpc('a'), false);
    assert.equal(events.hasPendingRpc(), true);
    const next = events.callRemoteProc('a');
    calls[0].resolve(Symbol('late'));
    calls[2].reject(new Error('late'));
    calls[1].resolve(f.Player.local);
    await Promise.all([a, c]);
    assert.equal(await b, f.mp.players.local);
    assert.equal(events.hasPendingRpc('a'), true);
    calls[3].reject(new Error('timed out'));
    await assert.rejects(next, /timed out/);
    assert.equal(events.hasPendingRpc(), false);
    for (const stop of [() => events.cancelPendingRpc(), () => f.emit('disconnect'), () => f.mp.dispose()]) {
        const result = assert.rejects(events.callRemoteProc('stop'), { name: 'AbortError' });
        stop();
        calls.at(-1).resolve(1);
        await result;
    }
    assert.throws(() => events.hasPendingRpc(), /disposed/);
});

test('server player.notify renders the local GTA feed and unregisters on disposal', t => {
    const calls = [];
    const f = fixture(t, {
        beginTextCommandThefeedPost: label => calls.push(['begin', label]),
        addTextComponentSubstringPlayerName: text => calls.push(['message', text]),
        endTextCommandThefeedPostTicker: (...flags) => calls.push(['post', ...flags]),
    });
    const event = 'mint:ragemp:notify';
    assert.throws(() => f.server(event, null), /notification/);
    assert.throws(() => f.server(event, 'bad\0tail'), /notification/);
    f.server(event, '~g~Готово');
    assert.deepEqual(calls.splice(0), [['begin', 'STRING'], ['message', '~g~Готово'], ['post', false, true]]);
    f.mp.dispose();
    f.server(event, 'late');
    assert.equal(calls.length, 0);
});

test('object notifyStreaming filters only stream callbacks for that wrapper', t => {
    const f = fixture(t), object = new f.mint.Object(), vehicle = new f.Vehicle(), seen = [];
    const events = f.mp.events;
    let wrapped;
    events.add('entityCreated', value => { wrapped = value; });
    events.add('entityStreamIn', value => seen.push(['in', value.type]));
    events.add('entityStreamOut', value => seen.push(['out', value.type]));
    events.add('entityDestroyed', value => seen.push(['destroyed', value.type]));
    f.emit('baseObjectCreate', object);
    assert.equal(wrapped.isWeak, false);
    assert.equal(wrapped.notifyStreaming, true);
    assert.throws(() => { wrapped.notifyStreaming = 1; }, /boolean/);
    f.emit('gameEntityCreate', object);
    wrapped.notifyStreaming = false;
    f.emit('gameEntityDestroy', object);
    f.emit('gameEntityCreate', object);
    f.emit('gameEntityCreate', vehicle);
    wrapped.notifyStreaming = true;
    f.emit('gameEntityDestroy', object);
    wrapped.notifyStreaming = false;
    f.emit('baseObjectRemove', object);
    assert.deepEqual(seen, [['in', 'object'], ['in', 'vehicle'], ['out', 'object'], ['destroyed', 'object']]);
    assert.deepEqual(f.errors, []);
});

test('browser pool iteration uses a snapshot, including during destruction', t => {
    const pool = fixture(t).mp.browsers;
    const first = pool.new('package://first.html'), second = pool.new('package://second.html');
    assert.equal(pool.exists(undefined), false);
    assert.equal(pool.size, 2);
    assert.deepEqual([...pool], [first, second]);
    pool.toArrayFast().pop();
    const seen = [];
    pool.apply((view, value) => seen.push([view.id, value]), 'test');
    assert.deepEqual(seen, [[first.id, 'test'], [second.id, 'test']]);
    pool.forEachFast(view => view.destroy());
    assert.equal(pool.size, 0);
});
const wire = 'mint:ragemp:';

test('unassigned key slots do not prevent valid game bindings or register key zero', t => {
    const f = fixture(t);
    const calls = [];
    for (const value of [NaN, 65, NaN]) f.mp.keys.bind(value, true, () => calls.push(value));
    f.mp.keys.unbind(NaN, true);
    f.emit('keydown', 0);
    f.emit('keydown', 65);
    assert.deepEqual(calls, [65]);
    assert.equal(f.warnings.filter(line => line.includes('mp.keys.bind')).length, 1);
    for (const invalid of [null, undefined, -1, 256, '1', Infinity])
        assert.throws(() => f.mp.keys.bind(invalid, true, () => {}), /key code/);
    assert.throws(() => f.mp.keys.isDown(NaN), /key code/);
});

test('manual vehicle entry blocks only INPUT_ENTER and releases its tick', t => {
    const calls = [];
    const f = fixture(t, { disableControlAction: (...args) => calls.push(args) });
    const { controls } = f.mp.game;
    const before = f.ticks.size;
    assert.equal(controls.useDefaultVehicleEntering, true);
    assert.throws(() => { controls.useDefaultVehicleEntering = 1; }, /boolean/);
    controls.useDefaultVehicleEntering = false;
    controls.useDefaultVehicleEntering = false;
    f.tick();
    controls.useDefaultVehicleEntering = true;
    f.tick();
    assert.equal(f.ticks.size, before);
    assert.deepEqual(calls, [[0, 23, true]]);
});

test('ped-dependent render resumes on the next valid local ped after a respawn', t => {
    const f = fixture(t, {}, { waitForLocalPed: true });
    const seen = [];
    f.mp.events.add('render', () => seen.push(f.Player.local.scriptID));
    f.tick();
    f.Player.local.scriptID = 0;
    f.tick();
    f.Player.local.valid = false;
    f.tick();
    f.Player.local = new f.Player(18);
    f.Player.local.scriptID = 1007;
    f.tick();
    assert.deepEqual(seen, [1000, 1007]);
    assert.deepEqual(f.errors, []);
});

test('render isolates sync and async callbacks and rate-limits each failure independently', async t => {
    const f = fixture(t);
    let now = 100, later = 0;
    t.mock.method(Date, 'now', () => now);
    f.mp.events.add('render', function brokenHud() { throw new Error('bad HUD'); });
    f.mp.events.add('render', async function brokenMap() { throw new Error('bad map'); });
    f.mp.events.add('render', () => { later++; return false; });
    for (let i = 0; i < 10; i++) f.tick();
    await flush();
    assert.equal(later, 10);
    assert.equal(f.errors.length, 2);
    assert.match(f.errors[0], /bad HUD[\s\S]+brokenHud/);
    assert.match(f.errors[1], /bad map[\s\S]+brokenMap/);
    now += 5000;
    assert.equal(f.mp.events.call('render'), false);
    await flush();
    assert.equal(f.errors.length, 4);
    assert.ok(f.errors.slice(2).every(message => /9 similar errors suppressed/.test(message)));
});

test('CLR and JS lifecycle ids share membership, including late creation and ordered id reuse', t => {
    const f = fixture(t);
    const roster = new Map(), calls = [];
    f.Player.getByRemoteID = id => roster.get(id);
    Object.defineProperty(f.Player, 'all', { get() { assert.fail('lifecycle lookup enumerated the pool'); } });
    f.mp.events.add({
        playerJoin: player => calls.push(['join', player]),
        playerQuit: player => calls.push(['quit', player, player.dimension, player.health]),
        playerDeath: (player, reason, killer) => calls.push(['death', reason, killer]),
    });
    const relay = (name, ...args) => f.server(wire + 'lifecycle:' + name, ...args);
    for (const id of [-1n, 0x100000000n, 9007199254740993n, '18', 18.1, null]) {
        relay('join', id);
        relay('death', id, null);
    }
    relay('join', 18n);
    const first = new f.Player(18);
    roster.set(18, first);
    f.emit('baseObjectCreate', first);
    relay('join', 18);
    relay('death', 0xffffffffn, first);
    const one = f.mp.players.atRemoteId(18);
    assert.deepEqual(calls, [['join', one], ['death', 0xffffffff, one]]);
    first.valid = false;
    const second = new f.Player(18);
    roster.set(18, second);
    relay('join', 18n);
    assert.equal(calls.length, 2);
    relay('quit', 18n, { dimension: 7n, health: 45n });
    const two = f.mp.players.atRemoteId(18);
    assert.notEqual(one, two);
    assert.deepEqual(calls.slice(2), [['quit', one, 7, 45], ['join', two]]);
    assert.equal(f.mp.players.exists(one), false);
    assert.equal(f.mp.players.exists(two), true);
});

for (const disableFrameLoops of [false, true]) test(`C# auth, ready and Vue CEF callbacks interoperate with disableFrameLoops=${disableFrameLoops}`, t => {
    const f = fixture(t, {}, { disableFrameLoops });
    let browser, domReady;
    f.mp.events.add('authready', () => {
        browser = f.mp.browsers.new('package://gui/index.html');
        browser.execute('window.setData("auth", { visible: true });');
        browser.execute('window.dispatch("auth/ready", true);');
    });
    f.mp.events.add('cef:submit', value => f.mp.events.callRemote('auth:submit', value));
    f.mp.events.callRemote('client:installed');
    f.server('authready');
    assert.ok(browser, 'A direct C# client event needs no JS server envelope');
    const view = f.views.at(-1), pageEvents = new Map();
    const page = {
        received: [],
        mint: { on: (name, callback) => pageEvents.set(name, callback),
            emit: (name, ...args) => f.viewEvent(view, name, ...args) },
        document: { readyState: 'loading', addEventListener: (_name, callback) => { domReady = callback; } },
    };
    runInNewContext(createCefBootstrap() + '\nwindow = globalThis; window.setData = (...args) => received.push(args); window.dispatch = (...args) => received.push(args);', page);
    view.emit = (name, ...args) => pageEvents.get(name)(...args);
    assert.deepEqual(page.received, []);
    f.server(wire + 'ready');
    assert.deepEqual(f.sent.filter(([name]) => !name.startsWith(wire)), [['client:installed']]);
    domReady();
    assert.equal(JSON.stringify(page.received), JSON.stringify([['auth', { visible: true }], ['auth/ready', true]]));
    runInNewContext('mp.trigger("cef:submit", "example");', page);
    assert.deepEqual(f.sent.at(-1), ['auth:submit', 'example']);
});

test('FPS diagnostic disables recurring bridge work while async raycasts can still finish', async t => {
    let rayStatus = 1;
    const nativeNames = ['getPedBoneCoords', 'getScreenCoordFromWorldCoord', 'setTextFont', 'setTextScale',
        'setTextColour', 'setTextCentre', 'beginTextCommandDisplayText', 'addTextComponentSubstringPlayerName',
        'endTextCommandDisplayText', 'setTextOutline', 'drawRect'];
    const natives = Object.fromEntries(nativeNames.map(name => [name, () => assert.fail(`Unexpected frame native: ${name}`)]));
    natives.startShapeTestLosProbe = () => 1;
    natives.getShapeTestResultIncludingMaterial = () => [rayStatus, false];
    const f = fixture(t, natives, { disableFrameLoops: true });
    f.mp.events.add('render', () => assert.fail('Diagnostic mode must not forward render'));
    f.mp.events.add('playerResurrect', () => assert.fail('Diagnostic mode must not poll resurrection'));
    f.mp.nametags.enabled = true;
    const blip = f.mp.blips.new(1, [10, 0, 0], { drawDistance: 50 });
    const label = f.mp.labels.new('Example', [1, 0, 0], { los: true });
    assert.equal(blip.drawDistance, 50);
    assert.equal(label.los, true);
    f.emit('baseObjectCreate', f.mint.TextLabel.all[0]);
    const vehicle = new f.Vehicle();
    f.Player.local.vehicle = vehicle;
    f.Player.local.isLeavingVehicle = true;
    f.emit('startLeavingVehicle', vehicle, 1, f.Player.local);
    assert.equal(f.ticks.size, 0, 'render, nametags, state, ranged blips and LOS create no recurring ticks');
    f.tick();
    f.mp.events.reset();
    assert.equal(f.ticks.size, 0, 'Reset cannot restart enabled nametags');
    assert.match(f.warnings[0], /FPS diagnostic/);

    const probe = f.mp.raycasting.testPointToPointAsync([0, 0, 0], [1, 0, 0]);
    assert.equal(f.ticks.size, 1, 'An in-flight raycast retains its temporary completion poll');
    rayStatus = 2;
    f.tick();
    assert.equal(await probe, undefined);
    assert.equal(f.ticks.size, 0);
    f.emit('resourceStop');
    assert.equal(f.mint.PointBlip.all[0].valid, false);
    assert.equal(f.mint.TextLabel.all[0].valid, false);
    assert.deepEqual(f.errors, []);
});

test('Discord presence calls the resource scoped MiNT API', t => {
    const f = fixture(t), calls = [];
    f.mint.Discord = { setRichPresence: (...args) => calls.push(args), clearRichPresence: () => calls.push(['clear']) };
    f.mp.discord.update('GTA GO', 'Example player');
    f.mp.discord.clear();
    assert.deepEqual(calls, [['GTA GO', 'Example player'], ['clear']]);
});

test('client event failures report their event name and original stack', async t => {
    const f = fixture(t);
    const failure = new Error('client async failure');
    f.mp.events.add('async:client', async () => { await Promise.resolve(); throw failure; });
    assert.equal(f.mp.events.call('async:client'), undefined);
    await flush();
    assert.deepEqual(f.errors, [`RAGE async event 'async:client': ${failure.stack}`]);
});

test('synchronous client event failures log their full stack and still propagate', t => {
    const f = fixture(t), failure = new Error('native argument rejected');
    f.mp.events.add('server:sync:failure', () => { throw failure; });
    assert.throws(() => f.server('server:sync:failure'), error => error === failure);
    assert.deepEqual(f.errors, [`RAGE event 'server:sync:failure': ${failure.stack}`]);
});

test('async metadata and key failures report their callback without unhandled rejections', async t => {
    const f = fixture(t), failure = new Error('asset loading failed');
    f.mp.events.addDataHandler('weapon:current', async () => { throw failure; });
    f.mp.keys.bind(65, true, async () => { throw failure; });
    f.emit('syncedMetaChange', f.Player.local, 'weapon:current', 1, 0);
    f.emit('streamSyncedMetaChange', f.Player.local, 'weapon:current', 1, 0);
    f.emit('localMetaChange', 'weapon:current', 1, 0);
    f.emit('keydown', 65);
    await flush();
    assert.deepEqual(f.errors, [
        ...Array(3).fill(`RAGE async callback 'data:weapon:current': ${failure.stack}`),
        `RAGE async callback 'key:65:true': ${failure.stack}`,
    ]);
    f.mp.keys.bind(66, true, () => { throw failure; });
    f.mp.events.addDataHandler('sync:failure', () => { throw failure; });
    assert.throws(() => f.emit('keydown', 66), error => error === failure);
    assert.throws(() => f.emit('localMetaChange', 'sync:failure', 1, 0), error => error === failure);
});

test('browser execute carries large UTF-8 source atomically within WebView limits', t => {
    const f = fixture(t);
    const browser = f.mp.browsers.new('package://inventory/index.html');
    const view = f.views.at(-1);
    const pageEvents = new Map(), delivered = [];
    let ready;
    const page = {
        received: [], partial: false,
        mint: {
            on: (name, callback) => pageEvents.set(name, callback),
            emit: (name, ...args) => f.viewEvent(view, name, ...args),
        },
        document: { readyState: 'loading', addEventListener: (_name, callback) => { ready = callback; } },
    };
    runInNewContext(createCefBootstrap(), page);
    view.emit = (name, ...args) => {
        let bytes = 0, nodes = 0;
        const validate = value => {
            nodes++;
            if (Array.isArray(value)) { value.forEach(validate); return; }
            if (typeof value !== 'string') return;
            const size = Buffer.byteLength(value, 'utf8');
            assert.ok(size <= 16 * 1024, 'Each native event string stays within 16 KiB');
            assert.equal(Buffer.from(value, 'utf8').toString('utf8'), value, 'Chunks preserve Unicode code points');
            bytes += size;
        };
        args.forEach(validate);
        assert.ok(nodes <= 256 && bytes <= 64 * 1024);
        assert.ok(bytes + Buffer.byteLength(name) + 32 + nodes * 16 <= 64 * 1024, 'Keep room for framing');
        delivered.push([name, ...args]);
        pageEvents.get(name)(...args);
    };
    const prefix = 'globalThis.received.push(';
    const value = 'a'.repeat(16 * 1024 - prefix.length - 2) + '\u{1f642}' + '\u044f'.repeat(6000);
    const source = prefix + JSON.stringify(value) + ');';
    assert.ok(Buffer.byteLength(source) > 16 * 1024);
    browser.execute(source);
    browser.executeCached('globalThis.received.push("after");');
    assert.deepEqual(page.received, [], 'Queued source is not evaluated before readiness');
    const tooLarge = '// ' + 'x'.repeat(60 * 1024 - 2);
    assert.throws(() => browser.execute(tooLarge), /exceeds 60 KiB UTF-8/);
    ready();
    assert.deepEqual(page.received, [value, 'after'], 'Reassembly preserves exact source and call order');
    assert.equal(delivered.length, 2, 'One execute call is one atomic WebView event');
    assert.ok(Array.isArray(delivered[0][1]));
    assert.equal(delivered[0][1].join(''), source);
    assert.equal(typeof delivered[1][1], 'string', 'Small execute calls keep their existing encoding');
    ready();
    assert.equal(delivered.length, 2, 'Readiness does not replay execution');

    const boundary = 'globalThis.received.push("boundary"); //';
    browser.execute(boundary + 'x'.repeat(60 * 1024 - Buffer.byteLength(boundary)));
    assert.equal(page.received.at(-1), 'boundary');
    const beforeReject = delivered.length;
    assert.throws(() => browser.executeCached(tooLarge), /exceeds 60 KiB UTF-8/);
    assert.throws(() => browser.execute('// ' + '\u044f'.repeat(30 * 1024)), /exceeds 60 KiB UTF-8/);
    assert.equal(delivered.length, beforeReject, 'Oversized input never enters transport');
    assert.throws(() => browser.execute('globalThis.partial = true; /*' + 'x'.repeat(20000) + '*/ function {'),
        error => error.name === 'SyntaxError');
    assert.equal(page.partial, false, 'No prefix executes before the complete source parses');
    assert.throws(() => pageEvents.get(`${wire}browser:exec`)(['globalThis.partial = true;', 7]),
        /Expected JavaScript source chunks/);
    assert.equal(page.partial, false, 'Malformed framing is not evaluated');
});

test('client player streaming relays reset and one snapshot after ready, then native transitions only', t => {
    const f = fixture(t);
    const existing = new f.Player(18);
    const arriving = new f.Player(19);
    const stale = new f.Player(20);
    stale.valid = false;
    const vehicle = new f.Vehicle();
    f.Player.all.push(existing, arriving, stale);
    let snapshots = 0;
    Object.defineProperty(f.Player, 'streamedIn', {
        get() { snapshots++; return [f.Player.local, existing, existing, stale, vehicle]; },
    });
    const reports = () => f.sent.filter(([name]) => name.startsWith(`${wire}player:stream`));
    f.emit('gameEntityCreate', existing);
    f.emit('gameEntityDestroy', existing);
    assert.deepEqual(reports(), [], 'native events before ready cannot race server initialization');
    assert.equal(snapshots, 0);
    f.server(`${wire}ready`);
    assert.deepEqual(reports(), [[`${wire}player:stream:reset`], [`${wire}player:stream`, 18, true]]);
    assert.equal(snapshots, 1);
    f.server(`${wire}ready`);
    f.emit('gameEntityCreate', existing);
    f.emit('gameEntityCreate', f.Player.local);
    f.emit('gameEntityCreate', vehicle);
    f.emit('gameEntityCreate', stale);
    f.emit('gameEntityCreate', { remoteID: 21, valid: true });
    for (const id of [0, -1, 1.5, NaN, Infinity, 2 ** 32, '21']) {
        f.emit('gameEntityCreate', new f.Player(id));
    }
    assert.equal(reports().length, 2, 'duplicate, local, non-player and invalid stream-ins are ignored');
    f.emit('gameEntityDestroy', arriving);
    assert.equal(reports().length, 2, 'no out event is invented for a player not previously reported');
    f.emit('gameEntityCreate', arriving);
    arriving.valid = false;
    Object.defineProperty(arriving, 'remoteID', { get() { throw new Error('Host state is already gone'); } });
    f.emit('gameEntityDestroy', arriving);
    f.emit('gameEntityDestroy', arriving);
    f.emit('baseObjectRemove', arriving);
    assert.deepEqual(reports().slice(-2), [[`${wire}player:stream`, 19, true], [`${wire}player:stream`, 19, false]],
        'the retained network ID survives invalidation and duplicate removal notifications');
    f.tick();
    assert.equal(snapshots, 1, 'stream snapshots are not polled after the initial ready acknowledgment');
    assert.equal(f.ticks.size, 0);
    f.emit('disconnect');
    let ready = 0, localStream = 0;
    f.mp.events.add('playerReady', () => ready++);
    f.mp.events.add('entityStreamIn', () => localStream++);
    f.mp.events.callRemote('queued:after-stream-failure');
    f.mint.emitServer = (name, ...args) => {
        if (name === `${wire}player:stream:reset`) return false;
        if (name === `${wire}player:stream`) throw new Error('Stream transport unavailable');
        f.sent.push([name, ...args]);
        return true;
    };
    f.server(`${wire}ready`);
    assert.equal(ready, 1);
    assert.deepEqual(f.sent.at(-1), ['queued:after-stream-failure'],
        'stream transport failure cannot interrupt startup calls or playerReady');
    assert.equal(f.errors.length, 2);
    assert.match(f.errors[0], /player:stream:reset/);
    assert.match(f.errors[1], /Stream transport unavailable/);
    f.emit('gameEntityCreate', new f.Player(21));
    assert.equal(localStream, 1, 'failed stream relay cannot suppress the local entityStreamIn event');
    assert.equal(f.errors.length, 3);
    f.mp.dispose();
    f.emit('gameEntityDestroy', existing);
    assert.equal(reports().length, 4);
});

test('client stream bookkeeping resets on disconnect before the next connection snapshot', t => {
    const f = fixture(t);
    const player = new f.Player(18);
    f.Player.all.push(player);
    f.Player.streamedIn = [player];
    f.server(`${wire}ready`);
    const reports = () => f.sent.filter(([name]) => name.startsWith(`${wire}player:stream`));
    const before = reports().length;
    // On a kick MiNT invalidates the local player before draining the stream and firing disconnect.
    f.Player.local.valid = false;
    f.emit('gameEntityDestroy', player);
    f.emit('gameEntityCreate', player);
    f.emit('baseObjectRemove', player);
    assert.equal(reports().length, before, 'the transport is already closed during local teardown');
    f.emit('disconnect');
    f.emit('gameEntityDestroy', player);
    f.emit('gameEntityCreate', player);
    assert.equal(reports().length, before, 'disconnect clears state without sending reports');
    f.Player.local.valid = true;
    f.server(`${wire}ready`);
    assert.deepEqual(reports().slice(-2), [[`${wire}player:stream:reset`], [`${wire}player:stream`, 18, true]],
        'the next connection resets the server before replaying its current stream');
    f.emit('gameEntityDestroy', player);
    assert.deepEqual(reports().at(-1), [`${wire}player:stream`, 18, false]);
    assert.equal(reports().length, before + 3);
    assert.equal(f.ticks.size, 0);
});

test('custom nametags project streamed remote heads with squared player distance', t => {
    const boneCalls = [];
    const projectionCalls = [];
    const f = fixture(t, {
        getPedBoneCoords(handle, ...args) {
            boneCalls.push([handle, ...args]);
            return { x: handle - 1000, y: 6, z: 5 };
        },
        getScreenCoordFromWorldCoord(x, y, z) {
            projectionCalls.push([x, y, z]);
            return [x !== 6, x === 5 ? 2 : x / 10, 0.25];
        },
    });
    f.Player.local.pos = { x: 1, y: 2, z: 3 };
    f.Player.local.isStreamedIn = true;
    const addPlayer = (id, state = {}) => {
        const player = Object.assign(new f.Player(id), {
            scriptID: 1000 + id, isStreamedIn: true, pos: { x: 4, y: 6, z: 3 },
        }, state);
        f.Player.all.push(player);
        return player;
    };
    const visible = addPlayer(1);
    addPlayer(2, { valid: false });
    addPlayer(3, { isStreamedIn: false });
    addPlayer(4, { scriptID: 0 });
    addPlayer(5);
    addPlayer(6);
    let tags;
    f.mp.events.add('render', value => { tags = value; });
    f.mp.nametags.enabled = false;
    f.tick();
    assert.deepEqual(tags, [[f.mp.players.atRemoteId(1), 0.1, 0.25, 25]]);
    assert.deepEqual(boneCalls, [[1001, 31086, 0, 0, 0], [1005, 31086, 0, 0, 0], [1006, 31086, 0, 0, 0]]);
    assert.deepEqual(projectionCalls, [[1, 6, 5], [5, 6, 5], [6, 6, 5]]);
    visible.pos = { x: 1, y: 2, z: 8 };
    f.tick();
    assert.equal(tags[0][3], 25, 'vertical separation contributes to squared distance');
    visible.isStreamedIn = false;
    f.tick();
    assert.deepEqual(tags, [], 'streamed-out players disappear on the next frame');
    visible.isStreamedIn = true;
    visible.valid = false;
    f.tick();
    assert.deepEqual(tags, [], 'invalid handles never reach projection');
    assert.equal(f.mp.nametags.enabled, false);
    assert.throws(() => { f.mp.nametags.enabled = true; }, /nametags.*native.*unavailable/);
    assert.throws(() => { f.mp.nametags.enabled = 0; }, TypeError);
});

test('custom nametags require real native projection instead of returning fabricated data', t => {
    const f = fixture(t);
    assert.throws(() => { f.mp.nametags.enabled = false; }, /getPedBoneCoords.*unavailable/);
    let argumentsCount;
    f.mp.events.add('render', (...args) => { argumentsCount = args.length; });
    f.tick();
    assert.equal(argumentsCount, 0, 'ordinary render needs no nametag natives');
});

test('built-in nametags own the render tick without listeners and stop with the bridge', t => {
    const natives = Object.fromEntries(['getPedBoneCoords', 'getScreenCoordFromWorldCoord',
        'setTextFont', 'setTextScale', 'setTextColour', 'setTextCentre', 'setTextOutline',
        'beginTextCommandDisplayText', 'addTextComponentSubstringPlayerName',
        'endTextCommandDisplayText', 'drawRect'].map(name => [name, () => {}]));
    const f = fixture(t, natives);
    const initialTicks = f.ticks.size;
    f.mp.nametags.enabled = true;
    assert.equal(f.ticks.size, initialTicks + 1);
    const handler = () => {};
    f.mp.events.add('render', handler);
    f.mp.events.remove('render', handler);
    assert.equal(f.ticks.size, initialTicks + 1);
    f.mp.nametags.enabled = false;
    assert.equal(f.ticks.size, initialTicks);
    f.mp.nametags.enabled = true;
    f.mp.dispose();
    assert.equal(f.ticks.size, 0);
});

test('server alpha follows the streamed handle, respawn and removal without a frame loop', t => {
    const alpha = new Map();
    const calls = [];
    const f = fixture(t, {
        setEntityAlpha(handle, value, skin) { calls.push([handle, value, skin]); alpha.set(handle, value); },
        getEntityAlpha: handle => alpha.get(handle) ?? 255,
        resetEntityAlpha(handle) { calls.push([handle]); alpha.delete(handle); },
    });
    const key = 'mint:ragemp:entityAlpha';
    const ticks = f.ticks.size;
    const player = new f.Player(18);
    const vehicle = new f.Vehicle();
    const local = f.Player.local;
    const set = (entity, value) => {
        entity.getStreamSyncedMeta = name => name === key ? value : undefined;
        f.emit('streamSyncedMetaChange', entity, key, value);
    };
    player.scriptID = 0;
    set(player, 0);
    assert.equal(calls.length, 0);
    player.scriptID = 101;
    f.emit('gameEntityCreate', player);
    assert.deepEqual(calls.pop(), [101, 0, false]);
    set(player, 153);
    assert.deepEqual(calls.pop(), [101, 153, false]);
    f.emit('streamSyncedMetaChange', player, 'other', 30);
    f.emit('gameEntityDestroy', player);
    player.scriptID = 102;
    f.emit('gameEntityCreate', player);
    assert.deepEqual(calls.pop(), [102, 153, false]);
    set(player, undefined);
    assert.deepEqual(calls.pop(), [102]);
    set(player, 999);
    set(player, '0');
    set(vehicle, 0);
    assert.deepEqual(calls.pop(), [2000, 0, false]);
    set(local, 0);
    assert.deepEqual(calls.pop(), [1000, 0, false]);
    local.scriptID = 1001;
    f.emit('spawned');
    assert.deepEqual(calls.pop(), [1001, 0, false]);
    local.scriptID = 1002;
    f.emit('entityModelChange', local, 20, 30);
    assert.deepEqual(calls.pop(), [1002, 0, false]);
    assert.equal(f.ticks.size, ticks);
    alpha.set(vehicle.scriptID, 51); // A later script owns this change.
    f.mp.dispose();
    assert.deepEqual(calls, [[1002]]);
    assert.equal(alpha.get(vehicle.scriptID), 51);
});

test('private metadata changes reach only the local player data handler', t => {
    const f = fixture(t);
    const values = [];
    const callback = (...args) => values.push(args);
    f.mp.events.addDataHandler('private:test', callback);
    f.emit('localMetaChange', 'private:test', 0, false);
    assert.deepEqual(values, [[f.mp.players.local, 0, false]]);
    f.mp.events.removeDataHandler('private:test', callback);
    f.emit('localMetaChange', 'private:test', 1, 0);
    assert.equal(values.length, 1);
});

test('client lifecycle uses canonical players, suppresses initial roster joins and preserves quit snapshots', t => {
    const f = fixture(t);
    const joined = [];
    const quit = [];
    const deaths = [];
    f.mp.events.add({ playerJoin: player => joined.push(player), playerQuit: player => quit.push(player),
        playerDeath: (...args) => deaths.push(args) });
    const existing = new f.Player(18);
    f.Player.all.push(existing);
    f.server(`${wire}lifecycle:join`, 18, true);
    f.server(`${wire}lifecycle:join`, 18, true);
    f.server(`${wire}lifecycle:join`, 17);
    assert.equal(joined.length, 0);
    f.server(`${wire}lifecycle:join`, 19);
    assert.equal(joined.length, 0, 'unavailable players are never fabricated');
    const arriving = new f.Player(19);
    let alias = 'Earlier alias';
    arriving.getSyncedMeta = () => {
        if (!arriving.valid) throw new Error('Metadata is gone');
        return alias;
    };
    f.Player.all.push(arriving);
    f.emit('baseObjectCreate', arriving);
    assert.equal(joined.length, 1);
    assert.equal(joined[0], f.mp.players.atRemoteId(19));
    assert.equal(joined[0].name, 'Earlier alias');
    assert.equal(arriving.name, 'Player 19');
    assert.throws(() => { joined[0].name = 'spoofed'; }, /not supported/);
    f.server(`${wire}lifecycle:join`, 19);
    f.emit('gameEntityCreate', arriving);
    f.emit('gameEntityDestroy', arriving);
    assert.equal(joined.length, 1, 'streaming does not create extra joins');
    f.server(`${wire}lifecycle:death`, 123, existing);
    assert.deepEqual(deaths[0], [f.mp.players.local, 123, f.mp.players.atRemoteId(18)]);
    f.server(`${wire}lifecycle:death`, 456, null);
    assert.equal(deaths[1][2], null);
    f.server(`${wire}lifecycle:death`, 123, { remoteID: 18 });
    assert.equal(deaths.length, 2);
    const vehicle = new f.Vehicle();
    f.Vehicle.all.push(vehicle);
    alias = undefined;
    arriving.valid = false;
    f.server(`${wire}lifecycle:quit`, 19, { name: 'Departed', position: { x: 1, y: 2, z: 3 }, vehicleId: 701 });
    assert.equal(quit[0], joined[0]);
    assert.equal(quit[0].name, 'Departed');
    assert.deepEqual(quit[0].position.toArray(), [1, 2, 3]);
    assert.equal(quit[0].vehicle, f.mp.vehicles.atRemoteId(701));
    f.server(`${wire}lifecycle:quit`, 19, {});
    assert.equal(quit.length, 1);
    f.server(`${wire}lifecycle:join`, 20);
    f.server(`${wire}lifecycle:quit`, 20, { name: 'Never instantiated' });
    const neverJoined = new f.Player(20);
    f.Player.all.push(neverJoined);
    f.emit('baseObjectCreate', neverJoined);
    assert.equal(joined.length, 1);
    f.server(`${wire}lifecycle:join`, 21);
    f.emit('disconnect');
    const afterDisconnect = new f.Player(21);
    f.Player.all.push(afterDisconnect);
    f.emit('baseObjectCreate', afterDisconnect);
    assert.equal(joined.length, 1, 'disconnect drops pending joins');
});

test('client waypoints forward native events without polling; resurrection retains its state observer', t => {
    const f = fixture(t);
    const created = [];
    const order = [];
    const waypointEvents = ['playerCreateWaypoint', 'playerRemoveWaypoint', 'playerReachWaypoint'];
    const first = { x: 11, y: 22, z: 33 };
    const second = { x: 44, y: 55, z: 66 };
    f.emit('waypointCreated', first);
    f.mp.events.add({
        playerCreateWaypoint: position => { created.push(position); order.push('created'); },
        playerRemoveWaypoint: (...args) => { assert.equal(args.length, 0); order.push('removed'); },
        playerReachWaypoint: (...args) => { assert.deepEqual(args, [f.mp.players.local]); order.push('reached'); },
    });
    assert.equal(f.ticks.size, 0, 'waypoint subscriptions do not start a polling tick');
    f.tick();
    assert.equal(created.length, 0, 'subscribing does not replay an existing waypoint');
    f.emit('waypointCreated', first);
    f.emit('waypointRemoved', first);
    f.emit('waypointCreated', second);
    f.emit('waypointReached', second);
    f.emit('waypointRemoved', second);
    assert.deepEqual(created.map(value => value.toArray()), [[11, 22, 33], [44, 55, 66]]);
    assert.ok(created.every(value => value instanceof f.mp.Vector3));
    assert.deepEqual(order, ['created', 'removed', 'created', 'reached', 'removed']);
    for (const name of waypointEvents) {
        f.server(name, first);
        assert.throws(() => f.mp.events.addProc(name, () => {}), /Engine event/);
    }
    assert.equal(order.length, 5, 'network events cannot spoof waypoint notifications');
    f.mp.events.remove(waypointEvents);
    f.emit('waypointCreated', first);
    assert.equal(order.length, 5);
    f.mp.events.add('playerCreateWaypoint', () => order.push('unexpected'));
    f.mp.events.reset();
    f.emit('waypointCreated', first);
    assert.equal(order.length, 5);
    assert.equal(f.ticks.size, 0);

    let resurrected = 0;
    f.mp.events.add('playerResurrect', (...args) => { assert.equal(args.length, 0); resurrected++; });
    assert.equal(f.ticks.size, 1);
    f.emit('spawned');
    f.tick();
    assert.equal(resurrected, 0, 'ordinary spawn is not resurrection');
    f.Player.local.isDead = true;
    f.tick();
    f.Player.local.isDead = false;
    f.tick();
    f.tick();
    assert.equal(resurrected, 1);
    f.mp.events.remove('playerResurrect');
    assert.equal(f.ticks.size, 0);
    f.mp.dispose();
    f.emit('waypointCreated', first);
    f.emit('waypointReached', first);
    f.emit('waypointRemoved', first);
    assert.equal(order.length, 5);
});

test('client vehicle events use GTA seat indices while server exit messages keep driver zero', t => {
    const f = fixture(t);
    const vehicle = new f.Vehicle();
    f.Vehicle.all.push(vehicle);
    const player = f.Player.local;
    const observed = [];
    const events = ['playerStartEnterVehicle', 'playerEnterVehicle', 'playerStartExitVehicle', 'playerLeaveVehicle'];
    for (const name of events) f.mp.events.add(name, (_, seat) => observed.push([name, seat]));
    for (const [seat, clientIndex] of [[1, -1], [2, 0], [3, 1]]) {
        f.emit('startEnteringVehicle', vehicle, seat, player);
        player.vehicle = vehicle;
        player.seat = seat;
        f.emit('enteredVehicle', vehicle, seat);
        f.emit('startLeavingVehicle', vehicle, seat, player);
        assert.deepEqual(f.sent.at(-1), [`${wire}vehicle:startExit`, vehicle, seat - 1, true]);
        player.vehicle = null;
        f.emit('leftVehicle', vehicle, seat);
        assert.deepEqual(observed.splice(0), events.map(name => [name, clientIndex]));
        assert.deepEqual(f.sent.at(-1), [`${wire}vehicle:startExit`, vehicle, seat - 1, false]);
    }
});

test('client exit attempts relay the native vehicle and seat with start/cancellation deduplication', t => {
    const f = fixture(t);
    const vehicle = new f.Vehicle();
    f.Vehicle.all.push(vehicle);
    const player = f.Player.local;
    player.vehicle = vehicle;
    player.seat = 1;
    player.isLeavingVehicle = true;
    f.emit('startLeavingVehicle', vehicle, 1, player);
    f.emit('startLeavingVehicle', vehicle, 1, player);
    assert.deepEqual(f.sent, [[`${wire}vehicle:startExit`, vehicle, 0, true]]);
    f.tick();
    assert.equal(f.sent.length, 1);
    player.isLeavingVehicle = false;
    f.tick();
    assert.deepEqual(f.sent.at(-1), [`${wire}vehicle:startExit`, vehicle, 0, false]);
    assert.equal(f.ticks.size, 0);
    player.isLeavingVehicle = true;
    f.emit('startLeavingVehicle', vehicle, 1, player);
    f.emit('leftVehicle', vehicle, 1);
    assert.deepEqual(f.sent.slice(-2), [[`${wire}vehicle:startExit`, vehicle, 0, true], [`${wire}vehicle:startExit`, vehicle, 0, false]]);
    f.emit('startLeavingVehicle', vehicle, 1, new f.Player(25));
    assert.equal(f.sent.length, 4, 'only local attempts are relayed');
});

test('client clicks use real cursor rays, preserve order and cancel only the matching lifecycle', async t => {
    const f = fixture(t);
    const clicks = [];
    f.mp.events.add('click', (...args) => clicks.push(args));
    f.emit('keydown', 1);
    assert.equal(f.rays.length, 0, 'hidden cursor does not issue click raycasts');
    f.mp.gui.cursor.show(false, true);
    f.emit('keydown', 4);
    assert.equal(f.rays.length, 0, 'middle mouse is outside the RAGE left/right contract');
    f.emit('keydown', 1);
    f.emit('keyup', 1);
    const hit = { hit: true, position: { x: 1, y: 2, z: 3 }, entity: 900 };
    f.rays[1].resolve(hit);
    await flush();
    assert.equal(clicks.length, 0);
    f.rays[0].resolve(hit);
    await flush();
    assert.deepEqual(clicks.map(args => args.slice(0, 6)), [
        [100, 200, 'down', 'left', 0.25, 0.5], [100, 200, 'up', 'left', 0.25, 0.5],
    ]);
    assert.deepEqual(clicks[0][6].toArray(), [1, 2, 3]);
    assert.equal(clicks[0][7], 900, 'RAGE click uses a raw GTA handle, not an invented entity wrapper');
    f.mp.events.add('render', () => {});
    f.emit('keydown', 2);
    f.mp.events.remove('render');
    f.rays[2].resolve(hit);
    await flush();
    assert.equal(clicks.length, 3, 'removing an unrelated subscription preserves pending clicks');
    f.emit('keydown', 1);
    f.mp.events.reset();
    f.mp.events.add('click', (...args) => clicks.push(args));
    f.rays[3].resolve(hit);
    await flush();
    assert.equal(clicks.length, 3, 'old clicks are not delivered to later subscribers');
    f.emit('keydown', 1);
    f.rays[4].reject(new Error('ray unavailable'));
    await flush();
    assert.match(f.errors.at(-1), /ray unavailable/);
    f.emit('keydown', 1);
    f.mp.dispose();
    f.rays[5].resolve(hit);
    await flush();
    assert.equal(clicks.length, 3);
});

test('voice availability is independent of resource mute, volume and push-to-talk controls', t => {
    const f = fixture(t);
    f.mint.Voice = { inputAvailable: false, muteInput: false, voiceControlsEnabled: true };
    const voice = f.mp.voiceChat;
    assert.equal(voice.isAllowed, false);
    f.mint.Voice.inputAvailable = true;
    voice.muted = true;
    f.mint.Voice.voiceControlsEnabled = false;
    assert.equal(voice.isAllowed, true);
    assert.equal(voice.muted, true);
    assert.throws(() => { voice.isAllowed = false; }, TypeError);
    delete f.mint.Voice.inputAvailable;
    assert.throws(() => voice.isAllowed, /Voice.inputAvailable/);
});

test('chat routes only to the marked local page, replays content once and drops stale scripts', t => {
    const f = fixture(t);
    const { gui, browsers } = f.mp;
    gui.chat.show(false);
    gui.chat.activate(false);
    const wire = 'mint:ragemp:browser:';
    const first = browsers.new('package://chat/index.html');
    const firstView = f.views.at(-1);
    const messages = [];
    firstView.emit = (...args) => messages.push(args);
    first.markAsChat();
    first.markAsChat();
    gui.chat.push('before');
    gui.chat.clear();
    gui.chat.push('after');
    gui.execute('init()');
    f.viewEvent(firstView, 'loadStart');
    gui.chat.activate(false);
    assert.deepEqual(messages, []);
    f.viewEvent(firstView, wire + 'ready', 'page1');
    f.viewEvent(firstView, wire + 'ready', 'page1');
    assert.deepEqual(messages, [
        [wire + 'call', 'chat:clear'], [wire + 'call', 'chat:show', true],
        [wire + 'call', 'chat:activate', false], [wire + 'call', 'chat:push', 'after'],
        [wire + 'exec', 'init()'],
    ]);
    gui.chat.show(false);
    assert.deepEqual(messages.at(-1), [wire + 'call', 'chat:show', false]);
    f.server('mint:ragemp:chat:message', 'server');
    assert.deepEqual(messages.at(-1), [wire + 'call', 'chat:push', 'server']);
    assert.throws(() => gui.execute('🚗'.repeat(16000)), /60 KiB/);
    f.viewEvent(firstView, wire + 'ready', 'page2');
    assert.equal(messages.filter(e => e[0] === wire + 'exec').length, 1);
    assert.equal(messages.filter(e => e[1] === 'chat:push' && e[2] === 'server').length, 2);
    const second = browsers.new('package://chat2/index.html');
    const secondView = f.views.at(-1);
    const other = [];
    secondView.emit = (...args) => other.push(args);
    second.markAsChat();
    gui.execute('discard()');
    first.markAsChat();
    f.viewEvent(secondView, wire + 'ready', 'late');
    assert.deepEqual(other, []);
    second.markAsChat();
    first.destroy();
    gui.execute('own()');
    assert.deepEqual(other.at(-1), [wire + 'exec', 'own()']);
    // A navigation or redirect initiated in the page bypasses the JS url setter.
    secondView.url = 'https://example.invalid/redirect';
    assert.throws(() => gui.execute('external()'), /markAsChat/);
    gui.chat.push('private');
    assert.deepEqual(other.at(-1), [wire + 'exec', 'own()']);
    second.url = 'package://other.html';
    assert.throws(() => gui.execute('late()'), /markAsChat/);
    second.markAsChat();
    f.viewEvent(secondView, 'loadError');
    assert.throws(() => gui.execute('late()'), /markAsChat/);
    second.destroy();
    assert.throws(() => second.markAsChat(), /destroyed/);
    assert.throws(() => browsers.new('https://example.invalid/').markAsChat(), /local/);
    assert.throws(() => browsers.newHeadless('package://chat/index.html', 100, 50).markAsChat(), /headless/);
});

test('browser load failures reset pending work and known unavailable engine events fail explicitly', async t => {
    const f = fixture(t);
    const failures = [];
    f.mp.events.add('browserLoadingFailed', browser => failures.push(browser));
    const browser = f.mp.browsers.new('package://ui/index.html');
    const view = f.views[0];
    const pending = assert.rejects(browser.callProc('page:pending'), /navigated/);
    f.viewEvent(view, 'loadError', 'failed-url', -105, 'name not resolved');
    await pending;
    assert.deepEqual(failures, [browser]);
    const staleFailure = [...view.events.get('loadError')][0];
    browser.destroy();
    staleFailure();
    assert.equal(failures.length, 1);
    assert.equal(view.events.get('loadError').size, 0);
    assert.throws(() => f.mp.events.add('outgoingDamage', () => {}), /not supported.*getPedBoneIndex/);
    for (const name of ['playerDamage', 'incomingDamage', 'meleeActionDamage',
        'trailerAttached', 'trailerDetached', 'explosion', 'projectile',
        'playerRuleTriggered', 'pauseMenuItemSelect', 'pauseMenuItemChange',
        'replayEditorRequest', 'uncaughtException', 'unhandledRejection', 'playerWeaponShot']) {
        const error = name.endsWith('Damage') ? /not supported.*weaponDamage/ : /not supported/;
        if (['uncaughtException', 'unhandledRejection', 'playerWeaponShot'].includes(name)) {
            assert.throws(() => f.mp.events.add(name, () => {}), error, name);
        } else {
            assert.equal(f.mp.events.add(name, () => {}), f.mp.events);
            assert.match(f.warnings.at(-1), name === 'incomingDamage' ? /after local health/ : error);
        }
        assert.throws(() => f.mp.events.addProc(name, () => {}),
            name.endsWith('Damage') ? error : /Engine event|not supported/, name);
    }
    let custom = 0;
    f.mp.events.add('my:custom', () => custom++);
    f.server('my:custom');
    assert.equal(custom, 1);
});

test('outgoingDamage resolves the actual skeleton tag and only synchronous true vetoes the MiNT hit', t => {
    const resolved = [], hits = [];
    const f = fixture(t, { getPedBoneIndex: (handle, tag) => { resolved.push([handle, tag]); return 22; } });
    const { events, players } = f.mp;
    const target = new f.Player(9);
    target.scriptID = 91;
    const hit = (tag, attacker = f.Player.local) =>
        f.decide('weaponDamage', target, 0xfe123456, 32.5, { x: 0, y: 1, z: 0 }, 20, attacker, tag);
    assert.deepEqual(hit(31086), []);
    const allow = (...args) => { hits.push(args); return false; };
    events.add('outgoingDamage', allow);
    events.add('outgoingDamage', () => 50);
    events.add('outgoingDamage', async () => true);
    assert.deepEqual(hit(31086), [undefined]);
    assert.deepEqual(hits[0].slice(2), [players.local, 0xfe123456, 22, 32.5]);
    assert.equal(hits[0][0], players.local);
    assert.equal(hits[0][1].remoteId, 9);
    assert.deepEqual(resolved, [[91, 31086]]);
    events.add('outgoingDamage', () => true);
    assert.deepEqual(hit(undefined), [false]);
    assert.equal(hits[1][4], -1);
    assert.deepEqual(hit(31086, target), [undefined]);
    assert.equal(resolved.length, 1);
    f.server('outgoingDamage', 'spoof');
    assert.equal(hits.length, 2);
    assert.throws(() => events.callRemote('outgoingDamage'), /Engine event/);
    assert.throws(() => events.addProc('outgoingDamage', () => {}), /Engine event/);
    events.remove('outgoingDamage');
    assert.deepEqual(hit(31086), []);
    events.add('outgoingDamage', allow);
    f.mp.dispose();
    assert.equal(f.listenerCount('weaponDamage'), 0);
});

test('playerWeaponImpact forwards contacts separately from weapon shots and stops with its last listener', t => {
    const f = fixture(t), { events } = f.mp, seen = [];
    const name = 'playerWeaponImpact';
    const tickCount = f.ticks.size;
    const point = { x: 0, y: 0, z: 0 };
    const handler = p => seen.push(p);
    assert.throws(() => events.add(name, handler), /update the MiNT client/);
    f.mint.WeaponShotTargetType = { RaycastHit: 1 };
    assert.equal(f.listenerCount(name), 0);
    events.add(name, handler);
    events.add(name, () => {});
    assert.equal(f.listenerCount(name), 1);
    assert.equal(f.listenerCount('playerWeaponShot'), 0);
    assert.equal(f.ticks.size, tickCount);
    f.emit('playerWeaponShot', { targetPosition: point });
    f.server(name, point);
    const browser = f.mp.browsers.new('package://ui/index.html');
    assert.throws(() => f.viewEvent(f.views[0], 'mint:ragemp:browser:event', name, point), /engine events|client scripts/);
    browser.destroy();
    assert.throws(() => events.callRemote(name, point), /Engine event/);
    assert.throws(() => events.addProc(name, handler), /Engine event/);
    assert.equal(seen.length, 0);
    f.emit(name, point);
    f.emit(name, point);
    assert.deepEqual(seen, [new f.mp.Vector3(point), new f.mp.Vector3(point)]);
    events.remove(name, handler);
    assert.equal(f.listenerCount(name), 1);
    events.remove(name);
    assert.equal(f.listenerCount(name), 0);
    events.add(name, handler);
    f.mp.dispose();
    assert.equal(f.listenerCount(name), 0);
});

test('playerWeaponShot subscribes on demand, preserves each shot and never accepts remote or browser events', t => {
    const f = fixture(t), { events } = f.mp, seen = [];
    const name = 'playerWeaponShot';
    const handler = (...args) => seen.push(args);
    assert.throws(() => events.add(name, handler), /update the MiNT client/);
    f.mint.WeaponShotTargetType = Object.freeze({ TrajectoryEnd: 0, RaycastHit: 1, RaycastMiss: 2 });
    const tickCount = f.ticks.size;
    assert.equal(f.listenerCount(name), 0);
    const other = () => {};
    events.add({ [name]: handler });
    events.add(name, other);
    assert.equal(f.listenerCount(name), 1);
    const vehicle = new f.Vehicle();
    const point = { x: 1, y: 2, z: 3 };
    f.emit('playerWeaponShoot', 17, 8, 7);
    f.server(name, point, vehicle);
    const browser = f.mp.browsers.new('package://ui/index.html');
    assert.throws(() => f.viewEvent(f.views[0], 'mint:ragemp:browser:event', name, point), /engine events|client scripts/);
    assert.throws(() => events.addProc(name, handler), /Engine event/);
    assert.throws(() => events.callRemoteProc(name), /Engine event/);
    assert.throws(() => events.callRemote(name), /Engine event/);
    assert.throws(() => events.callRemoteUnreliable(name), /Engine event/);
    browser.destroy();
    assert.equal(seen.length, 0);
    f.emit(name, { targetPosition: point, targetEntity: vehicle });
    f.emit(name, { targetPosition: point, targetEntity: vehicle });
    f.emit(name, { targetPosition: point });
    vehicle.valid = false;
    f.emit(name, { targetPosition: point, targetEntity: vehicle });
    assert.equal(seen.length, 4);
    assert.deepEqual(seen[0][0], new f.mp.Vector3(point));
    assert.equal(seen[0][1].type, 'vehicle');
    assert.equal(seen[0][1], seen[1][1]);
    assert.equal(seen[2][1], undefined);
    assert.equal(seen[3][1], undefined);
    assert.equal(f.ticks.size, tickCount);
    events.remove(name, handler);
    assert.equal(f.listenerCount(name), 1);
    events.remove([name]);
    assert.equal(f.listenerCount(name), 0);
    events.add(name, handler);
    events.reset();
    assert.equal(f.listenerCount(name), 0);
    events.add(name, handler);
});

test('dummy lifecycle subscriptions stay local to client engine events', t => {
    const f = fixture(t);
    const browser = f.mp.browsers.new('package://ui/index.html');
    const view = f.views[0];
    const before = f.sent.length;
    for (const name of ['dummyEntityCreated', 'dummyEntityDestroyed']) {
        let calls = 0;
        const handler = () => calls++;
        f.mp.events.add({ [name]: handler });
        assert.deepEqual(f.mp.events.getAllOf(name), [handler]);
        f.server(name, 7, {});
        assert.equal(calls, 0, 'generic server events cannot forge dummy lifecycle');
        assert.throws(() => f.mp.events.addProc(name, () => {}), /Engine event/);
        assert.throws(() => f.mp.events.callRemote(name), /Engine event|client scripts/);
        assert.throws(() => f.mp.events.callRemoteUnreliable(name), /Engine event|client scripts/);
        assert.throws(() => f.mp.events.callRemoteProc(name), /Engine event|client scripts/);
        assert.throws(() => f.viewEvent(view, 'mint:ragemp:browser:event', name, 7, {}), /engine events/);
        assert.equal(calls, 0, 'CEF cannot forge dummy lifecycle');
        f.mp.events.remove(name, handler);
    }
    assert.equal(f.sent.length, before, 'engine names never enter remote transport');
    browser.destroy();
});
