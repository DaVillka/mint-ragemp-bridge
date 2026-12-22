import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatClient } from './chat-client.js';
import { EventHub } from './shared.js';

function fixture(t) {
    const local = new Map();
    const server = new Map();
    const timers = new Map();
    const sent = [];
    const errors = [];
    let cursorDepth = 0;
    let controlsEnabled = true;
    let timerId = 0;
    const add = (map, name, callback) => {
        if (!map.has(name)) map.set(name, new Set());
        map.get(name).add(callback);
    };
    const remove = (map, name, callback) => map.get(name)?.delete(callback);
    const emit = (map, name, ...args) => { for (const handler of [...map.get(name) ?? []]) handler(...args); };
    class WebView {
        static all = [];
        valid = true;
        focused = false;
        events = new Map();
        sent = [];
        constructor(url, overlay) { this.url = url; this.overlay = overlay; WebView.all.push(this); }
        on(name, callback) { add(this.events, name, callback); }
        off(name, callback) { remove(this.events, name, callback); }
        emit(...args) { this.sent.push(args); }
        focus() { this.focused = true; }
        unfocus() { this.focused = false; }
        destroy() { this.valid = false; }
    }
    const mint = {
        WebView,
        on: (name, callback) => add(local, name, callback), off: (name, callback) => remove(local, name, callback),
        onServer: (name, callback) => add(server, name, callback), offServer: (name, callback) => remove(server, name, callback),
        emitServer: (...args) => { sent.push(args); return true; },
        setTimeout: callback => { timers.set(++timerId, callback); return timerId; }, clearTimeout: id => timers.delete(id),
        showCursor: visible => { cursorDepth += visible ? 1 : -1; },
        toggleGameControls: enabled => { controlsEnabled = enabled; },
        gameControlsEnabled: () => controlsEnabled,
        logError: message => errors.push(message),
    };
    const events = new EventHub();
    const chat = createChatClient(mint, events);
    t.after(() => {
        chat.dispose();
        assert.equal(timers.size, 0);
        assert.ok([...local.values(), ...server.values()].every(handlers => handlers.size === 0));
    });
    return { mint, events, chat, sent, errors, WebView,
        get view() { return WebView.all[0]; },
        get cursorDepth() { return cursorDepth; },
        get controlsEnabled() { return controlsEnabled; },
        local: (name, ...args) => emit(local, name, ...args),
        server: (name, ...args) => emit(server, name, ...args),
        ui: (name, ...args) => emit(WebView.all[0].events, name, ...args),
    };
}

test('chat buffers a bounded history until its UI loads and replays state safely after navigation', t => {
    const f = fixture(t);
    for (let i = 0; i < 105; i++) f.chat.api.push(`Message ${i}`);
    assert.equal(f.view.url, 'http://resource/chat/index.html');
    assert.equal(f.view.overlay, true);
    assert.deepEqual(f.view.sent, []);
    f.chat.api.colors = true;
    f.ui('chatloaded');
    assert.deepEqual(f.view.sent.slice(0, 3), [['clearChat'], ['setVisible', true], ['setColors', true]]);
    const messages = f.view.sent.filter(([name]) => name === 'appendMessage');
    assert.equal(messages.length, 100);
    assert.deepEqual(messages[0], ['appendMessage', null, 'Message 5']);
    assert.deepEqual(messages.at(-1), ['appendMessage', null, 'Message 104']);
    f.server('mint:ragemp:chat:message', '<img onerror="bad()"> !{red} literal text');
    assert.deepEqual(f.view.sent.at(-1), ['appendMessage', null, '<img onerror="bad()"> !{red} literal text']);
    f.chat.api.clear();
    f.ui('loadStart');
    f.chat.api.push('After navigation');
    f.view.sent.length = 0;
    f.ui('chatloaded');
    assert.deepEqual(f.view.sent.at(-1), ['appendMessage', null, 'After navigation']);
    assert.equal(f.view.sent.filter(([name]) => name === 'appendMessage').length, 1);
    assert.equal(f.chat.api.safeMode, true);
    f.chat.api.safeMode = true;
    assert.throws(() => { f.chat.api.safeMode = false; }, /not supported/);
    for (const value of [null, 7, 'bad\0message']) assert.throws(() => f.chat.api.push(value), /string/);
});

test('chat T and slash send notifications and one server message then release input on submit or Escape', t => {
    const f = fixture(t);
    const chats = [];
    const commands = [];
    f.events.add('playerChat', text => { chats.push(text); return false; });
    f.events.add('playerCommand', text => { commands.push(text); return true; });
    f.local('resourceStart');
    f.local('keyup', 84);
    assert.equal(f.view.focused, false, 'input waits for chatloaded');
    f.ui('chatloaded');
    f.local('keyup', 84);
    f.local('keyup', 84);
    assert.equal(f.view.focused, true);
    assert.equal(f.cursorDepth, 1);
    assert.equal(f.controlsEnabled, false);
    assert.deepEqual(f.view.sent.at(-1), ['openChat', false]);
    f.ui('chatmessage', '  Hello  ');
    assert.deepEqual(chats, ['Hello']);
    assert.deepEqual(f.sent, [['mint:ragemp:chat', 'Hello']]);
    assert.equal(f.view.focused, false);
    assert.equal(f.cursorDepth, 0);
    assert.equal(f.controlsEnabled, true);
    f.ui('chatmessage', 'duplicate');
    assert.equal(f.sent.length, 1);
    f.local('keyup', 191);
    assert.deepEqual(f.view.sent.at(-1), ['openChat', true]);
    f.ui('chatmessage', '/test one two');
    assert.deepEqual(commands, ['test one two']);
    assert.deepEqual(f.sent.at(-1), ['mint:ragemp:command', 'test one two']);
    f.local('keyup', 84);
    f.ui('chatclosed');
    f.local('keyup', 27);
    assert.equal(f.cursorDepth, 0);
    assert.equal(f.controlsEnabled, true);
    assert.equal(f.sent.length, 2, 'Escape does not submit');
    for (const value of ['', '/', 'a'.repeat(257), 'bad\0text', null]) {
        f.local('keyup', 84);
        f.ui('chatmessage', value);
    }
    assert.equal(f.sent.length, 2);
});

test('chat fallback can be replaced without stealing another UI focus, cursor request or control gate', t => {
    const f = fixture(t);
    f.chat.api.show(false);
    f.chat.api.activate(false);
    f.local('resourceStart');
    f.chat.api.push('Queued while replaced');
    f.local('keyup', 84);
    assert.equal(f.WebView.all.length, 0, 'disabled and hidden fallback does not create a view');
    f.chat.api.show(true);
    f.ui('chatloaded');
    const other = new f.WebView('http://resource/other.html', true);
    other.focused = true;
    f.local('keyup', 84);
    assert.equal(f.view.focused, false);
    other.focused = false;
    f.mint.toggleGameControls(false);
    f.local('keyup', 84);
    assert.equal(f.view.focused, false, 'another control gate is not overridden');
    f.mint.toggleGameControls(true);
    f.mint.showCursor(true);
    f.local('keyup', 84);
    assert.equal(f.cursorDepth, 2);
    f.chat.api.activate(false);
    assert.equal(f.cursorDepth, 1, 'closing releases only the chat cursor request');
    assert.equal(other.valid, true);
    f.local('keyup', 84);
    assert.equal(f.view.focused, false);
    f.chat.api.activate(true);
    assert.equal(f.view.focused, false, 'activation enables hotkeys without opening input');
    f.local('keyup', 84);
    assert.equal(f.view.focused, true);
    f.chat.api.show(false);
    assert.equal(f.view.focused, false);
    assert.equal(f.view.isVisible, false);
    f.mint.showCursor(false);
});

test('chat load failure and disposal release input and ignore stale UI callbacks', t => {
    const f = fixture(t);
    f.local('resourceStart');
    f.ui('chatloaded');
    f.local('keyup', 84);
    f.ui('loadError', 'ERR_FAILED', -2);
    assert.equal(f.cursorDepth, 0);
    assert.equal(f.controlsEnabled, true);
    assert.match(f.errors.at(-1), /failed to load: ERR_FAILED \(-2\)/);
    f.ui('chatloaded');
    f.local('keyup', 84);
    const staleLoaded = [...f.view.events.get('chatloaded')][0];
    const staleMessage = [...f.view.events.get('chatmessage')][0];
    f.view.unfocus = () => { throw new Error('unfocus failed'); };
    const view = f.view;
    f.chat.dispose();
    assert.equal(f.cursorDepth, 0);
    assert.equal(f.controlsEnabled, true);
    assert.equal(view.valid, false);
    assert.ok([...view.events.values()].every(handlers => handlers.size === 0));
    staleLoaded();
    staleMessage('late');
    assert.deepEqual(f.sent, []);
    assert.throws(() => f.chat.api.push('late'), /disposed/);
});
