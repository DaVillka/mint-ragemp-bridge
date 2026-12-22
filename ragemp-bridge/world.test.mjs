import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorldServer } from './world-server.js';
import { createWorldClient } from './world-client.js';

test('global traffic-light stubs warn once per property without fabricating or replaying a phase', () => {
    const player = { valid: true };
    const warnings = [];
    let disposed = false;
    const state = createWorldServer({
        Player: { all: [player] },
        resourceName: 'city',
        logWarning(message) { warnings.push(message); },
    }, () => assert.fail('A stub cannot send world state'), () => true,
        () => { if (disposed) throw new Error('disposed'); });
    const { trafficLights } = state.world;
    assert.equal(warnings.length, 0);
    trafficLights.locked = true;
    assert.equal(trafficLights.locked, undefined);
    trafficLights.locked = false;
    assert.equal(trafficLights.state, undefined);
    for (const phase of [0, 39, 48, 87]) {
        trafficLights.state = phase;
        assert.equal(trafficLights.state, undefined);
    }
    state.sync(player);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /server\/city.*trafficLights\.locked.*skipped.*setEntityTrafficlightOverride/);
    assert.match(warnings[1], /trafficLights\.state.*reads return undefined/);
    disposed = true;
    assert.throws(() => { trafficLights.state = 48; }, /disposed/);
    assert.throws(() => trafficLights.locked, /disposed/);
});

test('world state sends only to ready clients, replays final state and applies real native units', () => {
    const sent = [];
    const players = [{ valid: true, ready: true }, { valid: true, ready: false }, { valid: false, ready: true }];
    let disposed = false;
    const state = createWorldServer({ Player: { all: players } },
        (player, event, args) => sent.push([player, event, ...args]), player => player.ready,
        () => { if (disposed) throw new Error('disposed'); });
    const { world } = state;
    state.sync(players[1]);
    assert.equal(sent.length, 0);
    world.time.hour = 15;
    world.time.minute = 25;
    assert.equal(sent.length, 0);
    world.time.set();
    assert.deepEqual(sent.pop(), [players[0], 'mint:ragemp:world', 'time', 15, 25, 0]);
    assert.throws(() => world.time.set(23, 60, 0), /0..59/);
    assert.equal(world.time.hour, 15);
    assert.throws(() => { world.time.second = NaN; }, /integer/);
    world.weather = 'clear';
    world.setWeatherTransition('rain', 600000);
    assert.deepEqual(sent.at(-1), [players[0], 'mint:ragemp:world', 'weather', 'RAIN', 600000]);
    assert.equal(world.weather, 'RAIN');
    assert.throws(() => world.setWeatherTransition('RAIN', -1), /milliseconds/);
    assert.throws(() => world.setWeatherTransition('foo'), /Unknown/);
    world.requestIpl('interior');
    world.removeIpl('interior');
    world.requestIpl('another');
    assert.throws(() => world.requestIpl('bad\0ipl'), /IPL/);
    sent.length = 0;
    state.sync(players[1]);
    assert.deepEqual(sent.map(([, , ...args]) => args), [
        ['weather', 'RAIN', 0], ['time', 15, 25, 0], ['ipl', 'interior', false], ['ipl', 'another', true],
    ]);

    const calls = [];
    const names = ['setClockTime', 'setWeatherTypeOvertimePersist', 'setWeatherTypeNowPersist',
        'requestIpl', 'removeIpl', 'clearWeatherTypePersist'];
    const natives = Object.fromEntries(names.map(name => [name, (...args) => calls.push([name, ...args])]));
    natives.isIplActive = name => name === 'interior';
    let receive;
    const mint = {
        onServer(name, callback) { assert.equal(name, 'mint:ragemp:world'); receive = callback; },
        offServer(name, callback) { assert.equal(name, 'mint:ragemp:world'); assert.equal(receive, callback); receive = null; },
    };
    const cleanup = createWorldClient(mint, natives);
    for (const [, , ...args] of sent) receive(...args);
    receive('weather', 'CLEAR', 2500);
    assert.deepEqual(calls, [
        ['setWeatherTypeNowPersist', 'RAIN'], ['setClockTime', 15, 25, 0],
        ['removeIpl', 'interior'], ['requestIpl', 'another'], ['setWeatherTypeOvertimePersist', 'CLEAR', 2.5],
    ]);
    const count = calls.length;
    for (const args of [['time', 24, 0, 0], ['time', 1, 2], ['weather', 'CLEAR', Infinity],
        ['weather', 'CLEAR\0', 0], ['ipl', 'interior', 'yes'], ['ipl', '\0', true], ['unknown']]) receive(...args);
    assert.equal(calls.length, count);
    const oldReceive = receive;
    cleanup();
    assert.equal(receive, null);
    assert.deepEqual(calls.slice(count), [
        ['clearWeatherTypePersist'], ['requestIpl', 'interior'], ['removeIpl', 'another'],
    ]);
    oldReceive('time', 1, 2, 3);
    cleanup();
    assert.equal(calls.length, count + 3);
    disposed = true;
    assert.throws(() => world.time.set(), /disposed/);
    assert.throws(() => world.requestIpl('interior'), /disposed/);
});

test('world cleanup attempts remaining IPL restores after native failures', () => {
    let receive;
    const restored = [];
    const firstError = new Error('weather cleanup failed');
    const cleanup = createWorldClient({
        onServer(_name, callback) { receive = callback; },
        offServer() {},
    }, {
        setWeatherTypeNowPersist() {},
        isIplActive: () => true,
        removeIpl() {},
        clearWeatherTypePersist() { throw firstError; },
        requestIpl(name) { restored.push(name); if (name === 'first') throw new Error('IPL cleanup failed'); },
    });
    receive('weather', 'CLEAR', 0);
    receive('ipl', 'first', false);
    receive('ipl', 'second', false);
    assert.throws(cleanup, error => error === firstError);
    assert.deepEqual(restored, ['first', 'second']);
    cleanup();
    assert.deepEqual(restored, ['first', 'second']);
});
