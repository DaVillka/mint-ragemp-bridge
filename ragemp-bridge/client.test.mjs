import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { createClientBridge } from './client.js';
import { installCefBridge } from './cef.js';
import { createBrowserRpc } from './browser-rpc.js';

const local = new Map();
const remote = new Map();
const procs = new Map();
const ticks = new Map();
const timers = new Map();
const sent = [];
const cursor = [];
const controls = [];
const views = [];
let nextTimer = 0;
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
    for (const handler of [...(map.get(name) ?? [])]) handler(...args);
    for (const handler of map.get('*') ?? []) handler(name, ...args);
};
class BaseObject { valid = true; }
class Player extends BaseObject {
    static all = [];
    static streamedIn = [];
    id = 0;
    remoteID = 17;
    scriptID = 900;
    pos = { x: 0, y: 0, z: 0 };
    health = 200;
    getSyncedMeta() { return undefined; }
    getStreamSyncedMeta() { return undefined; }
}
Player.local = new Player();
Player.all.push(Player.local);
class WebView extends BaseObject {
    constructor(url) { super(); this.options = url; this.url = typeof url === 'string' ? url : url.url; this.events = new Map(); this.sent = []; views.push(this); }
    static gpuAccelerationActive = true;
    textureDict = 'mint:test';
    textureName = 'texture';
    sendMouseMove(...args) { this.mouse = args; return true; }
    sendMouseButton(...args) { this.button = args; return true; }
    isVisible = true;
    focused = false;
    on(name, handler) { add(this.events, name, handler); }
    off(name, handler) { remove(this.events, name, handler); }
    emit(...args) { this.sent.push(args); }
    focus() { this.focused = true; }
    unfocus() { this.focused = false; }
    reload() {}
    destroy() { this.valid = false; }
}
const mint = {
    BaseObject, Player, WebView,
    Voice: { muteInput: false, outputVolume: 100 },
    on: (name, cb) => add(local, name, cb), off: (name, cb) => remove(local, name, cb),
    onServer: (name, cb) => add(remote, name, cb), offServer: (name, cb) => remove(remote, name, cb),
    onRpc: (name, cb) => procs.set(name, cb), offRpc: name => procs.delete(name),
    emitServer: (...args) => { sent.push(['reliable', ...args]); return true; },
    emitServerUnreliable: (...args) => { sent.push(['unreliable', ...args]); return true; },
    emitRpc: async (...args) => { sent.push(['rpc', ...args]); return 5; },
    everyTick: cb => { const id = nextTimer++; ticks.set(id, cb); return id; },
    clearEveryTick: id => ticks.delete(id),
    setTimeout: cb => { const id = nextTimer++; timers.set(id, cb); return id; },
    clearTimeout: id => timers.delete(id),
    isKeyDown: key => key === 65,
    isGameFocused: () => true, isFullScreen: () => false,
    showCursor: state => cursor.push(state), toggleGameControls: state => controls.push(state),
    getCursorPos: () => ({ x: 20, y: 30 }),
    LocalStorage: { get: () => undefined, set() {}, save() {} },
    log() {}, logWarning() {}, logError() {}, hash: () => 123,
};
const nativeCalls = [];
const mp = createClientBridge(mint, {
    getGameTimer: () => { nativeCalls.push(true); return 42; },
    startExpensiveSynchronousShapeTestLosProbe: () => 12,
    getShapeTestResultIncludingMaterial: () => [2, true, [1, 2, 3], [0, 0, 1], 456, Player.local.scriptID],
});
assert.ok(mp.players.local instanceof mp.Player);
assert.equal(mp.system.isFocused, true);
assert.equal(mp.system.isFullscreen, false);
mint.isGameFocused = () => false;
mint.isFullScreen = () => true;
assert.equal(mp.system.isFocused, false);
assert.equal(mp.system.isFullscreen, true);
mp.Player.prototype.displayId = function () { return this.remoteId; };
assert.equal(mp.players.local.displayId(), 17);
assert.equal(Player.prototype.displayId, undefined);
assert.equal(mp.raycasting.testPointToPoint([0, 0, 0], [1, 2, 3]).entity, mp.players.local);
const localPayload = { player: mp.players.local };
const localCalls = [];
mp.events.add('local:test', (...args) => { localCalls.push(args); return false; });
mp.events.add('local:test', (...args) => { localCalls.push(args); });
assert.equal(mp.events.callLocal('local:test', localPayload, 42), false);
assert.deepEqual(localCalls, [[localPayload, 42], [localPayload, 42]]);
assert.equal(localCalls[0][0], localPayload, 'Local events preserve argument identity');
assert.equal(sent.length, 0, 'Local events never send to the server');
assert.equal(mp.events.callLocal('local:missing'), undefined);
assert.throws(() => mp.events.callLocal(''), /event name/i);
const localError = new Error('local handler failed');
mp.events.add('local:failure', () => { throw localError; });
assert.throws(() => mp.events.callLocal('local:failure'), error => error === localError);
let ready = 0;
const initialPayload = { nested: { value: 1, bytes: new Uint8Array([7, 8]) }, player: mp.players.local };
assert.equal(mp.events.callRemote('startup:first', initialPayload), true);
mp.events.callRemote('startup:second', 2);
initialPayload.nested.value = 99;
initialPayload.nested.bytes[0] = 99;
assert.equal(sent.length, 0, 'Startup events wait for the bridge acknowledgment');
assert.throws(() => mp.events.callRemote('mint:ragemp:invoke'), /reserved/);
mp.events.add('playerReady', () => {
    ready++;
    assert.deepEqual(sent.slice(-2).map(value => value[1]), ['startup:first', 'startup:second'],
        'Queued calls flush before playerReady handlers');
});
dispatch(local, 'resourceStart');
assert.deepEqual(sent.at(-1), ['reliable', 'mint:ragemp:ready']);
dispatch(remote, 'mint:ragemp:ready');
assert.equal(sent.at(-2)[2].nested.value, 1, 'Queued arguments retain their call-time snapshot');
assert.deepEqual(sent.at(-2)[2].nested.bytes, new Uint8Array([7, 8]));
assert.equal(sent.at(-2)[2].player, Player.local, 'Entity wrappers are converted before queueing');
const startupSent = sent.length;
dispatch(remote, 'mint:ragemp:ready');
assert.equal(ready, 1);
assert.equal(sent.length, startupSent, 'Duplicate acknowledgments do not replay queued calls');
let rendered = 0;
mp.events.add({ render: () => rendered++ });
assert.equal(ticks.size, 1);
for (const tick of ticks.values()) tick();
assert.equal(rendered, 1);
mp.events.remove('render');
assert.equal(ticks.size, 0);
let spawned = 0;
mp.events.add('playerSpawn', () => spawned++);
dispatch(remote, 'playerSpawn');
assert.equal(spawned, 0);
dispatch(local, 'spawned');
assert.equal(spawned, 1);
let controller;
mp.events.add('entityControllerChange', (...args) => { controller = args; });
dispatch(local, 'netOwnerChange', Player.local, null);
assert.equal(controller[0], mp.players.local);
assert.equal(controller[1], null);
let command;
mp.events.add('consoleCommand', value => { command = value; });
dispatch(local, 'consoleCommand', 'example', 'a', 'b');
assert.equal(command, 'example a b');
assert.equal(mp.gui.isGpuRenderingEnabled, true);
mp.voiceChat.muted = true;
mp.voiceChat.defaultVolume = 0.42;
assert.equal(mint.Voice.muteInput, true);
assert.equal(mint.Voice.outputVolume, 42);
assert.equal(mp.voiceChat.defaultVolume, 0.42);
assert.throws(() => { mp.voiceChat.defaultVolume = NaN; }, /0\.\.1/);
assert.throws(() => { mp.voiceChat.muted = 1; }, /boolean/);
assert.throws(() => mp.events.callRemote('mint:ragemp:invoke'), /reserved/);
let payload;
mp.events.add('custom', value => { payload = value; });
dispatch(remote, 'custom', { x: 1 });
assert.equal(payload.x, 1);
mp.events.callRemoteUnreliable('position', 1);
assert.deepEqual(sent.at(-1), ['unreliable', 'position', 1]);
assert.equal(await mp.events.callRemoteProc('sum', 2, 3), 5);
mp.events.addProc('client:sum', (a, b) => a + b);
assert.equal(await procs.get('client:sum')(2, 4), 6);
mp.events.addProc('client:sum', () => undefined);
assert.equal(await procs.get('client:sum')(), undefined);
assert.throws(() => mp.events.addProc('playerSpawn', () => {}), /Engine event/);
mp.gui.cursor.show(true, true);
mp.gui.cursor.show(true, true);
mp.gui.cursor.show(false, true);
assert.deepEqual(cursor, [true]);
assert.deepEqual(controls, [false, true]);
assert.deepEqual(mp.gui.cursor.position, [20, 30]);
const chatView = views.find(value => value.url === 'http://resource/chat/index.html');
assert.ok(chatView);
dispatch(chatView.events, 'chatloaded');
dispatch(local, 'keyup', 84);
assert.equal(chatView.focused, true);
assert.equal(controls.at(-1), false);
const blockedControls = controls.length;
mp.gui.cursor.show(true, true);
dispatch(chatView.events, 'chatclosed');
assert.equal(chatView.focused, false);
assert.equal(controls.length, blockedControls, 'closing chat preserves the gamemode cursor control lock');
mp.gui.cursor.show(false, true);
assert.equal(controls.at(-1), true);
const sentBeforeUnsupported = sent.length;
for (const [name, error] of [
    ...['playerEnterPickup', 'trailerAttached', 'trailerDetached']
        .map(name => [name, /not supported/]),
    ...['playerDamage', 'incomingDamage', 'meleeActionDamage']
        .map(name => [name, /not supported.*weaponDamage/]),
    ['explosion', /explosion.*not supported.*MiNT server explosion.*mint-server\.on/],
    ['projectile', /projectile.*not supported.*MiNT server startProjectile.*mint-server\.on/],
    ['uncaughtException', /uncaughtException.*not supported.*resourceError.*mint-client\.on.*mint-server\.on/],
    ['unhandledRejection', /unhandledRejection.*not supported.*\.catch\(\).*try\/catch.*await/],
    ['playerRuleTriggered', /not supported.*server validation.*custom events/],
    ['replayEditorRequest', /not supported.*replay editor.*remove this integration/],
    ...['pauseMenuItemSelect', 'pauseMenuItemChange'].map(name => [name, /not supported.*WebView.*events/]),
    ...['entityModelChange', 'incomingConnection', 'vehicleDeath', 'vehicleDamage']
        .map(name => [name, /not supported.*mp\.events\.add.*server scripts/]),
]) {
    if (name === 'uncaughtException' || name === 'unhandledRejection') {
        assert.throws(() => mp.events.add(name, () => {}), error);
        assert.throws(() => mp.events.add({ [name]: () => {} }), error);
    } else {
        assert.equal(mp.events.add(name, () => {}), mp.events);
        mp.events.add({ [name]: () => {} });
        assert.equal(mp.events.getAllOf(name).length, name === 'incomingDamage' ? 2 : 0);
        mp.events.remove(name);
    }
    assert.throws(() => mp.events.call(name), error);
    assert.throws(() => mp.events.callRemote(name), error);
    assert.throws(() => mp.events.callRemoteUnreliable(name), error);
    assert.throws(() => mp.events.addProc(name, () => {}), error);
    assert.throws(() => mp.events.callRemoteProc(name), error);
    assert.equal(procs.has(name), false);
    assert.deepEqual(mp.events.getAllOf(name), []);
    let changed;
    mp.events.addDataHandler(name, (...args) => { changed = args; });
    dispatch(local, 'syncedMetaChange', Player.local, name, true, false);
    assert.deepEqual(changed, [mp.players.local, true, false], `${name} remains a valid metadata key`);
}
assert.equal(sent.length, sentBeforeUnsupported, 'unsupported events and RPC never reach the transport');
for (const name of ['dummyEntityCreated', 'dummyEntityDestroyed']) {
    let changed;
    mp.events.addDataHandler(name, (...args) => { changed = args; });
    dispatch(local, 'syncedMetaChange', Player.local, name, true, false);
    assert.deepEqual(changed, [mp.players.local, true, false], `${name} remains a valid metadata key`);
}
let keyCalls = 0;
mp.keys.bind(65, true, () => keyCalls++);
dispatch(local, 'keydown', 65);
assert.equal(keyCalls, 1);
assert.equal(mp.keys.isDown(65), true);
assert.throws(() => mp.keys.bind(256, true, () => {}), /key code/);
dispatch(remote, 'mint:ragemp:invoke', '0x9CD27B0045628463');
assert.equal(nativeCalls.length, 1);

const browser = mp.browsers.new('package://ui/index.html');
const view = views.at(-1);
assert.equal(view.url, 'http://resource/ui/index.html');
assert.throws(() => mp.gui.execute('1'), /markAsChat/);
assert.throws(() => mp.browsers.new('package://../private'), /Invalid/);
browser.call('hello', 123);
browser.executeCached('globalThis.example = 1');
assert.equal(view.sent.length, 0);
dispatch(view.events, 'mint:ragemp:browser:ready');
assert.deepEqual(view.sent, [
    ['mint:ragemp:browser:call', 'hello', 123],
    ['mint:ragemp:browser:exec', 'globalThis.example = 1'],
]);
dispatch(view.events, 'mint:ragemp:browser:ready');
assert.equal(view.sent.length, 2, 'executeCached must not replay side effects on navigation');
dispatch(view.events, 'mint:ragemp:browser:event', 'custom', 'CEF');
assert.equal(payload, 'CEF');
assert.throws(() => dispatch(view.events, 'mint:ragemp:browser:event', 'playerSpawn'), /engine events/);
assert.throws(() => dispatch(view.events, 'mint:ragemp:browser:event', 'playerCommand', '/admin'), /engine events/);
assert.throws(() => dispatch(view.events, 'mint:ragemp:browser:event', 'playerChat', 'forged'), /engine events/);
assert.equal(mp.browsers.exists({ id: browser.id }), false);

const cefEvents = new Map();
const cefSent = [];
const scope = {};
const cef = installCefBridge({
    on: (name, cb) => add(cefEvents, name, cb),
    emit: (...args) => cefSent.push(args),
}, scope);
let cefValue;
cef.events.add('hello', value => { cefValue = value; });
dispatch(cefEvents, 'mint:ragemp:browser:call', 'hello', 321);
assert.equal(cefValue, 321);
cef.trigger('clicked', 'button');
assert.deepEqual(cefSent.at(-1), ['mint:ragemp:browser:event', 'clicked', 'button']);
assert.equal(scope.mp, cef);
assert.throws(() => cef.trigger('mint:ragemp:invoke'), /reserved/);
cef.invoke('setTypingInChatState', true);
assert.deepEqual(cefSent.at(-1), ['mint:ragemp:browser:typing', true]);
assert.throws(() => cef.invoke('setTypingInChatState', 1), /boolean/);
cef.invoke('focus', true);
assert.deepEqual(cefSent.at(-1), ['mint:ragemp:browser:focus', true]);
assert.throws(() => cef.invoke('focus', 1), /focus must be a boolean/);

const rpcBrowser = mp.browsers.new('package://ui/index.html');
const rpcView = views.at(-1);
const pageEvents = new Map();
rpcView.emit = (name, ...args) => { rpcView.sent.push([name, ...args]); dispatch(pageEvents, name, ...args); };
const page = installCefBridge({
    on: (name, cb) => add(pageEvents, name, cb),
    emit: (name, ...args) => dispatch(rpcView.events, name, ...args),
}, { setTimeout: mint.setTimeout, clearTimeout: mint.clearTimeout });
const cursorBeforeFocus = cursor.length;
page.invoke('focus', true);
assert.equal(rpcView.focused, true);
assert.equal(view.focused, false, 'CEF focus belongs to the page that emitted it');
page.invoke('focus', false);
assert.equal(rpcView.focused, false);
assert.equal(cursor.length, cursorBeforeFocus, 'focus does not change cursor visibility');
assert.throws(() => dispatch(rpcView.events, 'mint:ragemp:browser:focus', 'true'), /focus must be a boolean/);
mp.gui.chat.show(false);
mp.gui.chat.activate(false);
const chatNotifications = [];
mp.events.add('playerChat', text => chatNotifications.push(['chat', text]));
mp.events.add('playerCommand', text => chatNotifications.push(['command', text]));
const beforeCefChat = sent.length;
const controlsBeforeCefChat = controls.length;
page.invoke('chatMessage', '  Hello from CEF  ');
page.invoke('chatMessage', ' /literal chat ');
page.invoke('command', ' /test one  two ');
page.invoke('command', ' test three ');
assert.deepEqual(chatNotifications, [
    ['chat', 'Hello from CEF'], ['chat', '/literal chat'],
    ['command', 'test one  two'], ['command', 'test three'],
]);
assert.deepEqual(sent.slice(beforeCefChat), [
    ['reliable', 'mint:ragemp:chat', 'Hello from CEF'],
    ['reliable', 'mint:ragemp:chat', '/literal chat', true],
    ['reliable', 'mint:ragemp:command', 'test one  two'],
    ['reliable', 'mint:ragemp:command', 'test three'],
]);
for (const operation of ['chatMessage', 'command']) {
    for (const value of [null, 1, {}, 'bad\0text']) assert.throws(() => page.invoke(operation, value), /string without NUL/);
    for (const value of ['', ' ', 'x'.repeat(257)]) page.invoke(operation, value);
}
page.invoke('command', ' / ');
for (const value of [null, {}, 'bad\0text', 'x'.repeat(257)]) {
    dispatch(rpcView.events, 'mint:ragemp:browser:chat', value);
    dispatch(rpcView.events, 'mint:ragemp:browser:command', value);
}
assert.throws(() => page.invoke('playerSpawn', 'forged'), /not supported/);
assert.equal(sent.length, beforeCefChat + 4, 'invalid CEF chat never reaches server transport');
assert.equal(chatNotifications.length, 4);
assert.equal(controls.length, controlsBeforeCefChat, 'custom chat submission does not own input or fallback controls');
page.events.addProc('page:sum', (a, b) => a + b);
assert.equal(await rpcBrowser.callProc('page:sum', 2, 7), 9);
mp.events.addProc('client:echo', value => value);
assert.equal(await page.events.callProc('client:echo', 5), 5);
mp.events.addProc('client:fail', () => { throw new Error('Expected failure'); });
await assert.rejects(page.events.callProc('client:fail'), /Expected failure/);
await assert.rejects(rpcBrowser.callProc('page:missing'), /Unknown browser procedure/);
page.events.removeProc('page:sum');
await assert.rejects(rpcBrowser.callProc('page:sum', 1, 2), /Unknown browser procedure/);
let finish;
page.events.addProc('page:pending', () => new Promise(resolve => { finish = resolve; }));
const pendingNavigation = assert.rejects(rpcBrowser.callProc('page:pending'), /navigated/);
rpcBrowser.reload();
await pendingNavigation;
finish('late reply');
await Promise.resolve();
const pendingTimersBefore = new Set(timers.keys());
const timedOut = assert.rejects(rpcBrowser.callProc('page:pending'), /timed out/);
for (const [id, callback] of timers) if (!pendingTimersBefore.has(id)) { timers.delete(id); callback(); }
await timedOut;
const requestsBefore = rpcView.sent.filter(([name]) => name.endsWith('rpc:request')).length;
dispatch(rpcView.events, 'mint:ragemp:browser:ready', 'next-page');
assert.equal(rpcView.sent.filter(([name]) => name.endsWith('rpc:request')).length, requestsBefore,
    'timed-out requests must not execute when the page becomes ready');
const pendingDestroy = assert.rejects(rpcBrowser.callProc('page:pending'), /disposed/);
const staleChat = [...rpcView.events.get('mint:ragemp:browser:chat')][0];
const staleCommand = [...rpcView.events.get('mint:ragemp:browser:command')][0];
rpcBrowser.destroy();
assert.equal(rpcView.events.get('mint:ragemp:browser:focus').size, 0);
assert.equal(rpcView.events.get('mint:ragemp:browser:chat').size, 0);
assert.equal(rpcView.events.get('mint:ragemp:browser:command').size, 0);
assert.throws(() => staleChat('late'), /destroyed/);
assert.throws(() => staleCommand('late'), /destroyed/);
assert.equal(chatNotifications.length, 4);
await pendingDestroy;
finish('late destroy reply');
const headless = mp.browsers.newHeadless('package://ui/index.html', 512, 256, false);
const textureView = views.at(-1);
assert.equal(textureView.options.output, 'runtimeTexture');
assert.deepEqual(textureView.options.size, { x: 512, y: 256 });
assert.equal(headless.headlessTextureName, 'texture');
headless.sendMouseClickEvent(2, 10, 20, false);
assert.deepEqual(textureView.mouse, [10, 20]);
assert.deepEqual(textureView.button, ['right', true]);
assert.throws(() => mp.browsers.newHeadless('package://ui/index.html', 10, 10, true), /forceFlip.*not supported.*false.*headlessTextureDict\/headlessTextureName/);
assert.throws(() => mp.browsers.newHeadless('package://ui/index.html', 0, 10), /dimensions/);

const failedTransport = createBrowserRpc(() => { throw new Error('Closed transport'); }, () => 1,
    { setTimeout: mint.setTimeout, clearTimeout: mint.clearTimeout });
await assert.doesNotReject(failedTransport.receiveRequest('request', 'sum', []));
failedTransport.dispose();
const failedView = views.at(-1);
failedView.destroy = () => { failedView.valid = false; throw new Error('Host destroy failed'); };
const lastBrowser = mp.browsers.new('package://ui/index.html');
const lastView = views.at(-1);

mp.dispose();
mp.dispose();
assert.throws(() => mp.system.isFocused, /disposed/);
assert.equal(view.valid, false);
assert.equal(lastView.valid, false, 'One failed destroy must not stop the remaining cleanup');
assert.equal(mp.browsers.length, 0);
assert.deepEqual(cursor, [true, true, false, false]);
assert.equal(procs.size, 0);
assert.equal(timers.size, 0);
assert.equal(ticks.size, 0);
assert.ok([...local.values(), ...remote.values()].every(set => set.size === 0));
assert.throws(() => mp.events.callRemote('late'), /disposed/);
assert.throws(() => mp.raycasting.testPointToPoint([0, 0, 0], [1, 2, 3]), /disposed/);

for (const packageRoot of ['../private', '/absolute', 'prepared//client_packages', 'prepared/./client_packages',
    'prepared\\client_packages', 'prepared/client_packages/', 'prepared/%2e%2e', 'prepared?query', null, 42]) {
    assert.throws(() => createClientBridge(mint, {}, { packageRoot }), /packageRoot/);
}
assert.ok([...local.values(), ...remote.values()].every(set => set.size === 0),
    'Invalid packageRoot must fail before registering bridge listeners');
const packaged = createClientBridge(mint, {}, { packageRoot: 'prepared/client_packages' });
const packagedBrowser = packaged.browsers.new('package://ui/index.html');
assert.equal(views.at(-1).url, 'http://resource/prepared/client_packages/ui/index.html');
packaged.browsers.new('http://package/browser//MinimapCompass/index.html');
assert.equal(views.at(-1).url, 'http://resource/prepared/client_packages/browser/MinimapCompass/index.html');
for (const url of ['http://package/../private', 'http://package/ui/../../private', 'http://package/',
    'http://package/ui\\private', 'http://package/ui?query']) {
    assert.throws(() => packaged.browsers.new(url), /Invalid/);
}
packagedBrowser.url = 'http://package/other//index.html';
assert.equal(packagedBrowser.url, 'http://resource/prepared/client_packages/other/index.html');
packagedBrowser.url = 'package://other/index.html';
assert.equal(packagedBrowser.url, 'http://resource/prepared/client_packages/other/index.html');
packaged.browsers.newHeadless('package://hud/index.html', 64, 32);
assert.equal(views.at(-1).url, 'http://resource/prepared/client_packages/hud/index.html');
packaged.browsers.new('https://example.test/ui');
assert.equal(views.at(-1).url, 'https://example.test/ui');
packaged.dispose();
assert.equal(timers.size, 0);
assert.ok([...local.values(), ...remote.values()].every(set => set.size === 0));

const bounded = createClientBridge(mint, {});
const beforeBounded = sent.length;
for (let index = 0; index < 64; index++) bounded.events.callRemote('old-session', index);
assert.throws(() => bounded.events.callRemote('overflow'), /startup queue limit exceeded/);
assert.equal(sent.length, beforeBounded);
dispatch(local, 'disconnect');
bounded.events.callRemote('next-session');
dispatch(remote, 'mint:ragemp:ready');
assert.deepEqual(sent.slice(beforeBounded), [
    ['reliable', 'mint:ragemp:player:stream:reset'], ['reliable', 'next-session'],
],
    'Disconnect clears the old startup queue and frees its capacity');
bounded.events.callRemote('already-ready', 3);
assert.deepEqual(sent.at(-1), ['reliable', 'already-ready', 3]);
bounded.dispose();

const abandoned = createClientBridge(mint, {});
abandoned.events.callRemote('disposed-startup');
abandoned.dispose();
const afterAbandoned = sent.length;
dispatch(remote, 'mint:ragemp:ready');
assert.equal(sent.length, afterAbandoned, 'Disposed bridges cannot flush startup events');

const startupErrors = [];
const failedStartup = createClientBridge({ ...mint,
    logError: message => startupErrors.push(message),
    emitServer(name, ...args) {
        if (name === 'rejected-startup') return false;
        if (name === 'throwing-startup') throw new Error('Transport unavailable');
        return mint.emitServer(name, ...args);
    },
}, {});
failedStartup.events.callRemote('rejected-startup');
failedStartup.events.callRemote('throwing-startup');
failedStartup.events.callRemote('remaining-startup');
let failedStartupReady = 0;
failedStartup.events.add('playerReady', () => failedStartupReady++);
dispatch(remote, 'mint:ragemp:ready');
dispatch(remote, 'mint:ragemp:ready');
assert.equal(failedStartupReady, 1);
assert.equal(startupErrors.length, 2);
assert.match(startupErrors[0], /rejected-startup.*rejected by MiNT/);
assert.match(startupErrors[1], /throwing-startup.*Transport unavailable/);
assert.deepEqual(sent.slice(afterAbandoned), [
    ['reliable', 'mint:ragemp:player:stream:reset'], ['reliable', 'remaining-startup'],
],
    'One rejected event must not silently discard the remaining queued calls or replay on another ack');
failedStartup.dispose();

Player.local.valid = false;
const delayedLocalPlayer = createClientBridge(mint, {});
const beforeDelayedReady = sent.length;
delayedLocalPlayer.events.callRemote('after-local-player');
let delayedReadyCount = 0;
delayedLocalPlayer.events.add('playerReady', () => delayedReadyCount++);
dispatch(local, 'resourceStart');
dispatch(local, 'connectionComplete');
dispatch(local, 'spawned');
for (const [id, callback] of [...timers]) { timers.delete(id); callback(); }
assert.equal(sent.length, beforeDelayedReady, 'All initial attempts wait for a valid local player');
Player.local.valid = true;
dispatch(local, 'baseObjectCreate', new Player());
assert.equal(sent.length, beforeDelayedReady, 'Another player creation does not trigger the local handshake');
dispatch(local, 'baseObjectCreate', Player.local);
assert.deepEqual(sent.slice(beforeDelayedReady), [['reliable', 'mint:ragemp:ready']]);
dispatch(remote, 'mint:ragemp:ready');
dispatch(remote, 'mint:ragemp:ready');
assert.deepEqual(sent.slice(beforeDelayedReady), [
    ['reliable', 'mint:ragemp:ready'], ['reliable', 'mint:ragemp:player:stream:reset'],
    ['reliable', 'after-local-player'],
]);
assert.equal(delayedReadyCount, 1);
dispatch(local, 'spawned');
dispatch(local, 'baseObjectCreate', Player.local);
dispatch(local, 'connectionComplete');
assert.equal(sent.length, beforeDelayedReady + 3, 'A ready bridge does not repeat its handshake on lifecycle events');
dispatch(local, 'disconnect');
delayedLocalPlayer.events.callRemote('after-respawn');
dispatch(local, 'spawned');
assert.deepEqual(sent.at(-1), ['reliable', 'mint:ragemp:ready']);
dispatch(remote, 'mint:ragemp:ready');
assert.deepEqual(sent.at(-1), ['reliable', 'after-respawn']);
assert.equal(delayedReadyCount, 2);
delayedLocalPlayer.dispose();

// Mods commonly mutate storage.data without flushing; RAGE saves it on disconnect.
{
    const saved = new Map();
    let saves = 0;
    let failSave = false;
    const errors = [];
    const storageHost = { ...mint, logError: message => errors.push(message), LocalStorage: {
        get: key => structuredClone(saved.get(key)),
        set: (key, value) => saved.set(key, structuredClone(value)),
        save() { if (failSave) throw new Error('Disk unavailable'); saves++; },
    } };
    createClientBridge(storageHost, {}).dispose();
    assert.equal(saves, 0, 'Unused storage does not cause a write');
    for (const end of ['disconnect', 'resourceStop', 'dispose']) {
        const bridge = createClientBridge(storageHost, {});
        bridge.storage.data.settings ??= {};
        bridge.storage.data.settings.lastEnd = end;
        bridge.storage.sessionData.temporary = true;
        const before = saves;
        if (end === 'dispose') bridge.dispose();
        else dispatch(local, end);
        assert.equal(saves, before + 1);
        bridge.dispose();
        const reopened = createClientBridge(storageHost, {});
        assert.deepEqual(reopened.storage.data, { settings: { lastEnd: end } });
        assert.deepEqual(reopened.storage.sessionData, {});
        reopened.dispose();
    }
    const failedStorage = createClientBridge(storageHost, {});
    failedStorage.storage.data.settings.lastEnd = 'failed';
    failSave = true;
    assert.throws(() => failedStorage.storage.flush(), /Disk unavailable/);
    assert.doesNotThrow(() => failedStorage.dispose());
    assert.ok(errors.some(message => /storage save failed.*Disk unavailable/.test(message)));
    assert.ok([...local.values(), ...remote.values()].every(set => set.size === 0));
}

// The host only resolves source files explicitly published to the client.
const manifest = readFileSync(new URL('./resource.toml', import.meta.url), 'utf8');
const fileList = manifest.match(/client_files\s*=\s*\[([\s\S]*?)\]/)[1];
const allowed = JSON.parse(`[${fileList.replace(/,\s*$/, '')}]`);
const checkedModules = new Set();
function checkClientModule(name) {
    if (checkedModules.has(name)) return;
    checkedModules.add(name);
    assert.ok(allowed.includes(name), `Unpublished client import: ${name}`);
    const source = readFileSync(new URL(name, import.meta.url), 'utf8');
    for (const [, path] of source.matchAll(/^import\s+[^;\n]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/gm)) {
        const dependency = posix.normalize(posix.join(posix.dirname(name), path));
        assert.ok(!dependency.startsWith('../'), 'Client import must stay inside the resource');
        checkClientModule(dependency);
    }
}
checkClientModule('prepared/client.js');
checkClientModule('cef.js');
assert.ok(!allowed.some(path => path.startsWith('gamemode/') || [
    'start-server.js', 'server.js', 'server-entry.js', 'server-loader.js', 'voice-server.js', 'world-server.js',
].includes(path)), 'Server implementation and original source folders must stay outside the client catalog');
console.log('Client/CEF bridge checks passed. No game process started.');
