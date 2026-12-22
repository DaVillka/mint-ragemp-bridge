import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext, Script } from 'node:vm';
import { createCefBootstrap, injectCefBootstrap } from './prepare-cef.mjs';

const url = 'http://resource/prepared/cef-bootstrap.js';

test('CEF failures identify the call across the WebView rethrow without copying its arguments', () => {
    const handlers = new Map();
    const page = { mint: { on: (name, handler) => handlers.set(name, handler), emit() {} } };
    runInNewContext(createCefBootstrap(), page);
    const exec = handlers.get('mint:ragemp:browser:exec');
    const call = handlers.get('mint:ragemp:browser:call');
    for (const [script, label] of [
        [["window.listern", "Event ('hud.war.info', 'private' true)"], 'window.listernEvent hud.war.info'],
        ["window.login('private' true)", 'window.login'],
        ["window.events.callEvent('private value' true)", 'window.events.callEvent'],
        ["('private' true)", ''],
    ]) {
        assert.throws(() => exec(script), error => error.name === 'SyntaxError'
            && error.message.startsWith(`[RAGE CEF browser.execute${label ? ' ' + label : ''}] `)
            && !error.message.includes('private'));
    }
    exec("mp.events.add('test:sync', () => { throw new Error('failed'); })");
    assert.throws(() => call('test:sync', 'private'), /\[RAGE CEF browser.call test:sync\] failed$/u);
    exec("globalThis.frozen = Object.freeze(new Error('frozen'))");
    assert.throws(() => exec('throw frozen'), error => error === page.frozen && error.message === 'frozen');
    exec('globalThis.completed = true');
    assert.equal(page.completed, true);
});

test('generated CEF event dispatcher reports rejected handlers by name and stack', async () => {
    const errors = [];
    const context = {
        mint: {on() {}, emit() {}},
        console: {error: text => errors.push(text)},
    };
    runInNewContext(createCefBootstrap(), context);
    const failure = new Error('CEF async failure');
    context.mp.events.add('async:cef', async () => { await Promise.resolve(); throw failure; });
    assert.equal(context.mp.events.call('async:cef'), undefined);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, [`RAGE CEF async event 'async:cef': ${failure.stack}`]);
});

test('classic bootstrap installs the real CEF bridge before page code and keeps lifecycle/RPC', async () => {
    const source = createCefBootstrap();
    new Script(source);
    assert.equal(source, createCefBootstrap());
    const hostEvents = new Map();
    const domEvents = new Map();
    const messages = [];
    const context = {
        mint: { on: (name, callback) => hostEvents.set(name, callback), emit: (...args) => messages.push(args) },
        document: { readyState: 'loading', addEventListener: (name, callback) => domEvents.set(name, callback) },
        addEventListener: (name, callback) => domEvents.set(name, callback),
        setTimeout, clearTimeout,
    };
    runInNewContext(source + "\nmp.events.add('page:event', value => globalThis.received = value); mp.trigger('page:first');", context);
    assert.equal(context.mp.events.constructor.name, 'Events');
    assert.deepEqual(messages, [['mint:ragemp:browser:event', 'page:first']]);
    hostEvents.get('mint:ragemp:browser:call')('page:event', 7);
    assert.equal(context.received, 7);
    domEvents.get('DOMContentLoaded')();
    assert.equal(messages.at(-1)[0], 'mint:ragemp:browser:ready');
    context.mp.events.addProc('sum', (a, b) => a + b);
    await hostEvents.get('mint:ragemp:browser:rpc:request')('request', 'sum', [2, 3]);
    assert.deepEqual(messages.at(-1), ['mint:ragemp:browser:rpc:response', 'request', true, 5]);
    assert.throws(() => context.mp.invoke('unknownHostCommand'), /not supported/);
    context.mp.invoke('focus', true);
    assert.deepEqual(messages.at(-1), ['mint:ragemp:browser:focus', true]);
    assert.throws(() => context.mp.invoke('focus', 'true'), /focus must be a boolean/);
    context.mp.invoke('setTypingInChatState', true);
    assert.deepEqual(messages.at(-1), ['mint:ragemp:browser:typing', true]);
    assert.throws(() => context.mp.invoke('setTypingInChatState', 1), /typing state/);
    context.mp.invoke('chatMessage', '/literal text');
    assert.deepEqual(messages.at(-1), ['mint:ragemp:browser:chat', '/literal text']);
    context.mp.invoke('command', '/test one two');
    assert.deepEqual(messages.at(-1), ['mint:ragemp:browser:command', '/test one two']);
    for (const command of ['chatMessage', 'command']) {
        for (const value of [null, {}, 1, 'bad\0text']) {
            assert.throws(() => context.mp.invoke(command, value), /string without NUL/);
        }
    }
    for (const [name, error] of [
        ['playerEnterPickup', /playerEnterPickup.*not supported.*playerPickup/],
        ['playerWeaponShot', /playerWeaponShot.*not supported.*client scripts/],
        ...['trailerAttached', 'trailerDetached'].map(name => [name, /not supported/]),
        ...['playerDamage', 'incomingDamage', 'outgoingDamage', 'meleeActionDamage']
            .map(name => [name, /not supported.*weaponDamage/]),
        ['explosion', /explosion.*not supported.*MiNT server explosion.*mint-server\.on/],
        ['projectile', /projectile.*not supported.*MiNT server startProjectile.*mint-server\.on/],
        ['uncaughtException', /uncaughtException.*not supported.*resourceError.*mint-client\.on.*mint-server\.on/],
        ['unhandledRejection', /unhandledRejection.*not supported.*\.catch\(\).*try\/catch.*await/],
        ['playerRuleTriggered', /not supported.*server validation.*custom events/],
        ['replayEditorRequest', /not supported.*replay editor.*remove this integration/],
        ...['pauseMenuItemSelect', 'pauseMenuItemChange'].map(name => [name, /not supported.*WebView.*events/]),
        ...['dummyEntityCreated', 'dummyEntityDestroyed']
            .map(name => [name, /not supported.*mp\.events\.add.*client scripts.*custom event/]),
        ...['entityModelChange', 'incomingConnection', 'vehicleDeath', 'vehicleDamage']
            .map(name => [name, /not supported.*mp\.events\.add.*server scripts/]),
    ]) {
        const before = messages.length;
        assert.throws(() => context.mp.events.add(name, () => {}), error);
        assert.throws(() => context.mp.events.add({ [name]: () => {} }), error);
        assert.throws(() => context.mp.events.call(name), error);
        assert.throws(() => context.mp.events.addProc(name, () => {}), error);
        assert.throws(() => context.mp.events.callProc(name), error);
        assert.throws(() => context.mp.trigger(name), error);
        assert.equal(messages.length, before, 'unsupported events never enter host transport');
    }
    context.mp.events.add('playerPickup', value => { context.pickup = value; });
    context.mp.events.call('playerPickup', 9);
    assert.equal(context.pickup, 9);
    domEvents.get('pagehide')();
    await assert.rejects(context.mp.events.callProc('closed'), /disposed/);
});

test('HTML injection is synchronous, preserves doctype and original page content', () => {
    const html = '\uFEFF<!-- build -->\n<!DOCTYPE html>\n<html><head><script>mp.trigger("first");</script></head><body></body></html>';
    const result = injectCefBootstrap(html, url);
    assert.ok(result.indexOf('<!DOCTYPE html>') < result.indexOf('data-mint-ragemp-bootstrap'));
    assert.ok(result.indexOf('data-mint-ragemp-bootstrap') < result.indexOf('<html>'));
    assert.equal(result.replace(`<script data-mint-ragemp-bootstrap src="${url}"></script>\n`, ''), html);
    assert.ok(!result.includes('type="module"') && !result.includes('async') && !result.includes('defer'));
    assert.ok(injectCefBootstrap('<div>fragment</div>', url).startsWith('<script '));
    for (const meta of ['<meta http-equiv="X-UA-Compatible" content="IE=edge">',
        "<META content='text/html; charset=UTF-8' HTTP-EQUIV='Content-Type' />",
        '<meta charset="UTF-8"><script>const text = "http-equiv";</script>']) {
        assert.ok(injectCefBootstrap(meta, url).endsWith(meta));
    }
    for (const policy of ['<meta http-equiv="Content-Security-Policy" content="script-src self">',
        "<META content='script-src none' HTTP-EQUIV='content-security-policy'>",
        '<meta content="x > y" http-equiv="Content-Security&#45;Policy">',
        '<meta http-equiv="X-UA-Compatible" content="IE=edge" http-equiv="Content-Security-Policy">',
        '<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">',
        '<meta http-equiv="X-UA-Compatible" content="IE=edge" name="extra">',
        '<meta http-equiv="X-UA-Compatible" content="IE&#61;edge">']) {
        assert.throws(() => injectCefBootstrap(policy, url), /Content-Security-Policy/);
    }
    assert.throws(() => injectCefBootstrap('<meta http-equiv="Content-Security-Policy"', url), /Unclosed/);
    assert.throws(() => injectCefBootstrap('<?xml version="1.0"?><html/>', url), /XML/);
    assert.throws(() => injectCefBootstrap('<!DOCTYPE html PUBLIC "legacy"><html/>', url), /doctype/);
    assert.throws(() => injectCefBootstrap(result, url), /already contains/);
    for (const invalid of ['https://example.test/boot.js', 'http://resource/../boot.js', 'http://resource/boot.js?x=1',
        'http://resource/boot.js" onload="evil', 'http://resource/%2e%2e/boot.js']) {
        assert.throws(() => injectCefBootstrap(html, invalid), /local resource URL/);
    }
});
