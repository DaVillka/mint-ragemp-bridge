// Adapted from MiNT's bundled chat resource; the stock UI can be hidden and disabled by a gamemode.
import { unsupported } from './shared.js';

export function createChatClient(mint, events, { setInputActive = active => mint.toggleGameControls(!active) } = {}) {
    const prefix = 'mint:ragemp:';
    const history = [];
    let view;
    let custom;
    let loaded = false;
    let opened = false;
    let cursorOwned = false;
    let visible = true;
    let enabled = true;
    let colors = false;
    let disposed = false;

    const check = () => { if (disposed) throw new Error('Chat has been disposed'); };
    const boolean = value => { if (typeof value !== 'boolean') throw new TypeError('Expected a boolean'); };
    const release = callback => {
        try { callback(); }
        catch (error) { mint.logError(`RAGE chat cleanup: ${error?.message ?? error}`); }
    };
    function stopTyping() {
        if (!custom?.typing) return;
        custom.typing = false;
        if (custom.focusOwned && custom.browser.valid) release(() => { custom.browser.inputEnabled = false; });
        custom.focusOwned = false;
        release(() => setInputActive(false));
    }
    function setTyping(browser, active) {
        check();
        boolean(active);
        if (custom?.browser !== browser || !hasLocalChat()) return;
        if (!active) return stopTyping();
        if (custom.typing || !custom.ready || !custom.enabled || !custom.visible) return;
        custom.focusOwned = !browser.inputEnabled;
        if (custom.focusOwned) browser.inputEnabled = true;
        custom.typing = true;
        try { setInputActive(true); }
        catch (error) { stopTyping(); throw error; }
    }
    function close() {
        stopTyping();
        const hadInput = opened;
        opened = false;
        if (view?.valid && hadInput) release(() => view.unfocus());
        if (cursorOwned) {
            cursorOwned = false;
            release(() => mint.showCursor(false));
        }
        if (hadInput) release(() => setInputActive(false));
        if (view?.valid && loaded && hadInput) release(() => view.emit('closeChat'));
    }
    function onLoaded() {
        if (disposed || !view?.valid) return;
        loaded = true;
        view.emit('clearChat');
        view.emit('setVisible', visible && !custom);
        view.emit('setColors', colors);
        for (const message of history) view.emit('appendMessage', null, message);
    }
    function onLoading() { close(); loaded = false; }
    function onLoadError(message, code) {
        if (disposed) return;
        onLoading();
        mint.logError(`RAGE chat UI failed to load: ${message ?? 'unknown error'} (${code ?? 'unknown code'})`);
    }
    function onMessage(value) {
        if (disposed || !opened || !enabled || !visible) return;
        close();
        submit(value, typeof value === 'string' && value.trim().startsWith('/'));
    }
    function submit(value, command) {
        check();
        if (typeof value !== 'string' || value.includes('\0')) return;
        const text = value.trim();
        if (!text || text.length > 256) return;
        const message = command ? text.replace(/^\//u, '').trim() : text;
        if (!message) return;
        events.call(command ? 'playerCommand' : 'playerChat', message);
        // An explicit CEF chat message may start with '/' without invoking a command.
        const args = !command && message.startsWith('/') ? [message, true] : [message];
        if (mint.emitServer(`${prefix}${command ? 'command' : 'chat'}`, ...args) === false) {
            api.push('Message was not sent: no server connection.');
        }
    }
    const viewListeners = [
        ['chatloaded', onLoaded], ['chatmessage', onMessage], ['chatclosed', close],
        ['loadStart', onLoading], ['loadError', onLoadError],
    ];
    function start() {
        if (disposed || custom || view?.valid || (!visible && !enabled)) return;
        loaded = false;
        try {
            view = new mint.WebView('http://resource/chat/index.html', true);
            view.isVisible = visible;
            for (const [name, callback] of viewListeners) view.on(name, callback);
        } catch (error) {
            if (view?.valid) {
                for (const [name, callback] of viewListeners) release(() => view.off(name, callback));
                release(() => view.destroy());
            }
            view = undefined;
            throw error;
        }
    }
    function open(insertSlash) {
        if (disposed || custom || !enabled || !visible || opened || mint.gameControlsEnabled?.() === false) return;
        if ((mint.WebView.all ?? []).some(other => other !== view && other.valid && other.focused)) return;
        start();
        if (!view?.valid || !loaded) return;
        try {
            opened = true;
            view.focus();
            mint.showCursor(true);
            cursorOwned = true;
            setInputActive(true);
            view.emit('openChat', insertSlash);
        } catch (error) {
            close();
            throw error;
        }
    }
    function onKeyUp(key) {
        if (key === 27) close();
        else if (key === 84 || key === 191) open(key === 191);
    }
    function mark(browser, ready, execute, isLocal) {
        check();
        if (custom?.browser === browser) return;
        close();
        if (view?.valid) view.isVisible = false;
        custom = { browser, execute, isLocal, pending: [], ready: false, visible: true, enabled: true };
        if (ready) onReady(browser);
    }
    function onReady(browser) {
        if (custom?.browser !== browser || custom.ready) return;
        custom.ready = true;
        browser.call('chat:clear');
        browser.call('chat:show', custom.visible);
        browser.call('chat:activate', custom.enabled);
        for (const message of history) browser.call('chat:push', message);
        for (const payload of custom.pending.splice(0)) custom.execute(payload);
    }
    function onReload(browser) {
        if (custom?.browser !== browser) return;
        stopTyping();
        custom.ready = false;
        custom.pending.length = 0;
    }
    function unmark(browser) {
        if (custom?.browser !== browser) return;
        stopTyping();
        custom = undefined;
        if (disposed) return;
        if (!view?.valid) return start();
        view.isVisible = visible;
        if (loaded) onLoaded();
    }
    function hasLocalChat() {
        if (!custom) return false;
        if (custom.browser.valid && custom.isLocal()) return true;
        unmark(custom.browser);
        return false;
    }
    function execute(payload) {
        check();
        if (!hasLocalChat()) return unsupported('mp.gui.execute', 'mark a local chat browser with browser.markAsChat()');
        if (custom.ready) return custom.execute(payload);
        if (custom.pending.length >= 32) throw new Error('Too many pending chat scripts');
        custom.pending.push(payload);
    }
    const api = {
        push(message) {
            check();
            if (typeof message !== 'string' || message.includes('\0')) throw new TypeError('Chat message must be a string without NUL');
            const useCustom = hasLocalChat();
            history.push(message);
            if (history.length > 100) history.shift();
            if (useCustom) {
                if (custom.ready) custom.browser.call('chat:push', message);
                return;
            }
            start();
            if (loaded && view?.valid) view.emit('appendMessage', null, message);
        },
        show(value) {
            check();
            boolean(value);
            if (hasLocalChat()) {
                custom.visible = value;
                if (!value) stopTyping();
                if (custom.ready) custom.browser.call('chat:show', value);
                return;
            }
            visible = value;
            if (value) enabled = true;
            else close();
            if (value) start();
            if (view?.valid) {
                view.isVisible = visible;
                if (loaded) view.emit('setVisible', visible);
            }
        },
        activate(value) {
            check();
            boolean(value);
            if (hasLocalChat()) {
                custom.enabled = value;
                if (!value) stopTyping();
                if (custom.ready) custom.browser.call('chat:activate', value);
                return;
            }
            enabled = value;
            if (!value) close();
        },
        clear() {
            check();
            history.length = 0;
            if (hasLocalChat()) {
                if (custom.ready) custom.browser.call('chat:clear');
                return;
            }
            if (loaded && view?.valid) view.emit('clearChat');
        },
        get colors() { return colors; },
        set colors(value) {
            check();
            boolean(value);
            colors = value;
            if (loaded && view?.valid) view.emit('setColors', colors);
        },
        get safeMode() { return true; },
        set safeMode(value) {
            check();
            boolean(value);
            if (!value) unsupported('mp.gui.chat.safeMode=false',
                'build a custom WebView chat for HTML content and disable the fallback with mp.gui.chat.show(false) and mp.gui.chat.activate(false)');
        },
    };
    mint.on('resourceStart', start);
    mint.on('connectionComplete', start);
    mint.on('disconnect', close);
    mint.on('keyup', onKeyUp);
    mint.onServer(`${prefix}chat:message`, api.push);
    const startTimer = mint.setTimeout(start, 0);
    return { api, submit, mark, onReady, onReload, unmark, execute, setTyping, dispose() {
        if (disposed) return;
        disposed = true;
        close();
        custom = undefined;
        release(() => mint.clearTimeout(startTimer));
        for (const [name, callback] of [['resourceStart', start], ['connectionComplete', start], ['disconnect', close], ['keyup', onKeyUp]]) {
            release(() => mint.off(name, callback));
        }
        release(() => mint.offServer(`${prefix}chat:message`, api.push));
        if (view) {
            for (const [name, callback] of viewListeners) release(() => view.off(name, callback));
            if (view.valid) release(() => view.destroy());
        }
        view = undefined;
        history.length = 0;
    } };
}
