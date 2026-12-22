import { EventHub, unsupported, eventRestriction, assertSupportedEvent } from './shared.js';
import { createBrowserRpc } from './browser-rpc.js';
import { installCefBridge } from './cef.js';

// Assemble only our known, dependency-free definitions. Gamemode source is never evaluated here.
export function createCefBootstrap() {
    const definitions = [unsupported, eventRestriction, assertSupportedEvent, EventHub, createBrowserRpc, installCefBridge]
        .map(value => Function.prototype.toString.call(value)).join('\n\n');
    return `// Generated MiNT RAGE CEF bootstrap.\n(() => {\n'use strict';\n`
        + `const prefix = 'mint:ragemp:browser:';\n${definitions}\ninstallCefBridge();\n})();\n`;
}

export function injectCefBootstrap(html, bootstrapUrl) {
    if (typeof html !== 'string') throw new TypeError('CEF HTML must be a string');
    if (typeof bootstrapUrl !== 'string' || !/^http:\/\/resource\/[A-Za-z0-9_./-]+$/.test(bootstrapUrl)
        || bootstrapUrl.slice('http://resource/'.length).split('/').some(part => !part || part === '.' || part === '..')) {
        throw new TypeError('CEF bootstrap must use an absolute local resource URL');
    }
    // Accept only two familiar, inert http-equiv forms. Do not move our script ahead of CSP,
    // character references, duplicate attributes or policies that require an HTML parser.
    for (const start of html.matchAll(/<meta\b/gi)) {
        let quote;
        let end = start.index + start[0].length;
        for (; end < html.length; end++) {
            const character = html[end];
            if (quote) { if (character === quote) quote = undefined; }
            else if (character === '"' || character === "'") quote = character;
            else if (character === '>') break;
            else if (character === '<') throw new Error('Ambiguous CEF meta tag requires an explicit bootstrap');
        }
        if (end === html.length) throw new Error('Unclosed CEF meta tag requires an explicit bootstrap');
        const tag = html.slice(start.index, end + 1);
        if (!/\bhttp-equiv\b/i.test(tag)) continue;
        const parsed = tag.match(/^<meta\s+(http-equiv|content)\s*=\s*(["'])([^"'<>]*)\2\s+(http-equiv|content)\s*=\s*(["'])([^"'<>]*)\5\s*\/?>$/i);
        const attributes = parsed && new Map([[parsed[1].toLowerCase(), parsed[3]], [parsed[4].toLowerCase(), parsed[6]]]);
        const kind = attributes?.get('http-equiv');
        const content = attributes?.get('content');
        const safe = attributes?.size === 2 && ((/^x-ua-compatible$/i.test(kind) && /^IE=edge$/i.test(content))
            || (/^content-type$/i.test(kind) && /^text\/html;\s*charset=utf-8$/i.test(content)));
        if (!safe) throw new Error('CEF http-equiv metadata (including Content-Security-Policy) requires an explicit compatible bootstrap');
    }
    if (/^\s*(?:\uFEFF\s*)?<\?xml\b/i.test(html)) {
        throw new Error('XML/XHTML CEF documents require an explicit bootstrap');
    }
    if (/\bdata-mint-ragemp-bootstrap\b/i.test(html)) {
        throw new Error('CEF HTML already contains a generated bootstrap');
    }
    // Preserve the initial doctype to avoid changing standards mode. An ordinary classic script
    // creates the implicit head if needed and runs before any following page script or body handler.
    const leading = html.match(/^\uFEFF?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype\s+html\s*>)?/i)?.[0] ?? '';
    if (/^<!doctype\b/i.test(html.slice(leading.length))) {
        throw new Error('CEF HTML uses an unsupported legacy or extended doctype');
    }
    const script = `<script data-mint-ragemp-bootstrap src="${bootstrapUrl}"></script>\n`;
    return html.slice(0, leading.length) + script + html.slice(leading.length);
}
