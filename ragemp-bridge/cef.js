import { EventHub, unsupported, assertSupportedEvent } from './shared.js';
import { createBrowserRpc } from './browser-rpc.js';

const prefix = 'mint:ragemp:browser:';

export function installCefBridge(host = globalThis.mint, scope = globalThis) {
    if (!host || typeof host.emit !== 'function' || typeof host.on !== 'function') {
        throw new Error('MiNT WebView host is unavailable');
    }
    if (scope.mp !== undefined) throw new Error('A browser mp API is already installed');
    class Events extends EventHub {
        add(name, handler) {
            return super.add(name, handler, event => assertSupportedEvent(event, false, true));
        }
        call(name, ...args) {
            assertSupportedEvent(name, false, true);
            return super.call(name, ...args);
        }
    }
    const events = new Events((name, error) =>
        (scope.console ?? globalThis.console).error(`RAGE CEF async event '${name}': ${error?.stack ?? error}`));
    const procedures = new Map();
    const rpc = createBrowserRpc((kind, ...args) => host.emit(`${prefix}rpc:${kind}`, ...args),
        (name, args) => {
            const handler = procedures.get(name);
            if (!handler) throw new Error(`Unknown browser procedure: ${name}`);
            return handler(...args);
        }, {
            setTimeout: (callback, delay) => (scope.setTimeout ?? globalThis.setTimeout)(callback, delay),
            clearTimeout: id => (scope.clearTimeout ?? globalThis.clearTimeout)(id),
        });
    events.addProc = (name, handler) => {
        if (typeof name !== 'string' || !name || name.startsWith('mint:ragemp:') || typeof handler !== 'function') {
            throw new TypeError('Expected a non-reserved procedure name and handler');
        }
        assertSupportedEvent(name, false, true);
        procedures.set(name, handler);
    };
    events.removeProc = name => procedures.delete(name);
    events.callProc = (name, ...args) => {
        assertSupportedEvent(name, false, true);
        return rpc.call(name, ...args);
    };
    const trigger = (name, ...args) => {
        if (typeof name !== 'string' || !name || name.startsWith('mint:ragemp:')) {
            throw new TypeError('Expected a non-reserved browser event name');
        }
        assertSupportedEvent(name, false, true);
        host.emit(`${prefix}event`, name, ...args);
    };
    // The WebView host rethrows listener failures on a timer. Annotate the
    // original error before that hop, without logging the script or its data.
    function annotate(error, source) {
        try {
            if (error instanceof Error && typeof error.message === 'string') {
                error.message = `[RAGE CEF ${source}] ${error.message}`;
            }
        } catch { /* A page can throw a frozen error. Preserve it as-is. */ }
    }
    function executeSource(code) {
        const start = code.slice(0, 256);
        const call = /^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(\s*/u.exec(start);
        if (!call || call[1].length > 96) return 'browser.execute';
        let source = 'browser.execute ' + call[1];
        if (/^(?:mp\.events\.call|(?:window\.)?(?:listernEvent|events\.callEvent))$/u.test(call[1])) {
            const event = /^(["'])([a-zA-Z_$][\w$.:-]{0,79})\1\s*[,)]/u.exec(start.slice(call[0].length));
            if (event) source += ' ' + event[2];
        }
        return source;
    }
    const call = (name, ...args) => {
        try { return events.call(name, ...args); }
        catch (error) {
            annotate(error, typeof name === 'string' && /^[\w$.:-]{1,80}$/u.test(name) ? 'browser.call ' + name : 'browser.call');
            throw error;
        }
    };
    const execute = code => {
        if (Array.isArray(code)) {
            if (!code.every(chunk => typeof chunk === 'string')) throw new TypeError('Expected JavaScript source chunks');
            code = code.join('');
        }
        if (typeof code !== 'string') throw new TypeError('Expected JavaScript source');
        // RAGE browser.execute intentionally evaluates gamemode code in its own page.
        try { (0, eval)(code); }
        catch (error) {
            annotate(error, executeSource(code));
            throw error;
        }
    };
    const mp = {
        events, trigger,
        invoke(command, value) {
            if (command === 'setTypingInChatState') {
                if (typeof value !== 'boolean') throw new TypeError('Chat typing state must be a boolean');
                return host.emit(`${prefix}typing`, value);
            }
            if (command === 'focus') {
                if (typeof value !== 'boolean') throw new TypeError('CEF focus must be a boolean');
                return host.emit(`${prefix}focus`, value);
            }
            if (command === 'chatMessage' || command === 'command') {
                if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('Chat message must be a string without NUL');
                return host.emit(`${prefix}${command === 'command' ? 'command' : 'chat'}`, value);
            }
            return unsupported(`CEF mp.invoke(${String(command)}) host command`,
                'use mp.trigger with a client mp.events.add handler, or mp.events.callProc for a response; migrate the host command logic to MiNT APIs');
        },
    };
    host.on(`${prefix}call`, call);
    host.on(`${prefix}exec`, execute);
    host.on(`${prefix}rpc:request`, rpc.receiveRequest);
    host.on(`${prefix}rpc:response`, rpc.receiveResponse);
    scope.addEventListener?.('pagehide', () => rpc.dispose(), { once: true });
    scope.mp = mp;
    const ready = () => host.emit(`${prefix}ready`, rpc.session);
    if (scope.document?.readyState === 'loading') {
        scope.document.addEventListener('DOMContentLoaded', ready, { once: true });
    } else {
        ready();
    }
    return mp;
}
