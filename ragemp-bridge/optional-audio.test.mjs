import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createCefBootstrap, injectCefBootstrap } from './prepare-cef.mjs';

const html = await readFile(new URL('./optional/audio/index.html', import.meta.url), 'utf8');
const script = await readFile(new URL('./optional/audio/audio.js', import.meta.url), 'utf8');
const base = 'http://resource/prepared/packages/audio/';
const url = 'https://radio.example.org:8000/live.mp3';

function page(allowed = [], files = []) {
    const commands = new Map(), events = [], policies = [], onHide = [], media = [], contexts = [];
    const warnings = [];
    class Audio {
        constructor() { media.push(this); }
        play() { return new Promise((resolve, reject) => { this.reject = reject; }); }
        pause() { this.paused = true; }
        removeAttribute(name) { delete this[name]; }
        load() { this.released = true; }
    }
    function node(...vectors) {
        const result = { connect(other) { this.output = other; }, disconnect() { this.disconnected = true; } };
        for (const name of vectors) for (const axis of 'XYZ') result[name + axis] = { value: 0 };
        return result;
    }
    class AudioContext {
        listener = node('position', 'forward', 'up');
        state = 'suspended';
        currentTime = 3;
        destination = {};
        constructor() { contexts.push(this); }
        createMediaElementSource(item) { return item.input = node(); }
        createPanner() { return node('position'); }
        createGain() {
            return { ...node(), gain: {
                setValueAtTime(...args) { this.start = args; },
                linearRampToValueAtTime(...args) { this.end = args; },
            } };
        }
        async resume() { this.state = 'running'; }
        async close() { this.state = 'closed'; }
    }
    const scope = {
        Audio, AudioContext, URL, clearTimeout, setTimeout,
        document: {
            readyState: 'loading', baseURI: base + 'index.html', addEventListener() {},
            querySelectorAll(selector) {
                if (selector === 'meta[name="audio-file"]') {
                    return files.map(([sound, content]) => ({ dataset: { sound }, content }));
                }
                assert.equal(selector, 'meta[name="audio-url"]');
                return allowed.map(content => ({ content }));
            },
            createElement(tag) { assert.equal(tag, 'meta'); return {}; },
            head: { appendChild: meta => policies.push(meta) },
        },
        console: { warn: message => warnings.push(message) },
        addEventListener(name, fn) { if (name === 'pagehide') onHide.push(fn); },
        mint: { on: (name, fn) => commands.set(name, fn), emit: (...args) => events.push(args) },
    };
    runInNewContext('globalThis.window = globalThis;\n' + createCefBootstrap() + '\n' + script, scope);
    const exec = commands.get('mint:ragemp:browser:exec');
    const call = (name, value) => exec(name + '(' + JSON.stringify(JSON.stringify(value)) + ')');
    return { media, contexts, policies, events, warnings, exec, call, hide: () => onHide.forEach(fn => fn()) };
}

test('local audio aliases resolve before the OGG fallback and keep failure diagnostics local', async () => {
    const alias = ['radio/on', 'effects/click.mp3'];
    const { call, media, warnings } = page([url], [alias]);
    call('playSound', { id: 1, sound: './radio/on' });
    assert.equal(media[0].src, base + 'assets/effects/click.mp3');
    media[0].error = { code: 4 };
    media[0].onerror();
    assert.match(warnings[0], /assets\/effects\/click\.mp3 \(MediaError 4\)/u);
    call('play2DRadio', { url });
    media[1].reject(new Error('private: ' + url));
    await Promise.resolve();
    assert.equal(warnings[1], 'Audio playback failed for external stream (Error).');
    assert.throws(() => page([], [alias, alias]), /unique sound name/);
    for (const invalid of ['../escape', url, '/root', '%2e%2e', 'a\\b', '']) {
        assert.throws(() => page([], [['name', invalid]]), /local file path/);
        assert.throws(() => page([], [[invalid, 'local.mp3']]), /unique sound name/);
    }
});

test('optional audio page accepts the local CEF bootstrap and has no external dependencies', () => {
    const result = injectCefBootstrap(html, 'http://resource/prepared/cef-bootstrap.js');
    assert.ok(result.indexOf('cef-bootstrap.js') < result.indexOf('src="audio.js"'));
    assert.doesNotMatch(html, /https?:|<iframe|<meta name="audio-url"/iu);
});

test('2D files resolve in assets, and completion returns the original ID through the bridge', () => {
    const { call, media, contexts, events } = page();
    call('playSound', { id: 10, sound: 'radio/on', volume: 0.02, loop: false });
    assert.equal(media[0].src, base + 'assets/radio/on.ogg');
    assert.equal(media[0].volume, 0.02);
    assert.equal(contexts.length, 0);
    media[0].onended();
    assert.ok(media[0].paused && media[0].released);
    assert.deepEqual(events, [['mint:ragemp:browser:event', 'sounds.trigger', 'onEnd', 10]]);
    call('playSound', { id: 'bell', sound: './cloud/sound/bell.mp3', volume: 50 });
    assert.equal(media[1].src, base + 'assets/cloud/sound/bell.mp3');
    assert.equal(media[1].volume, 0.5);
    media[1].onerror();
    assert.equal(events.at(-1).at(-1), 'bell');
});

test('replacement, explicit stop and pagehide release media without spurious end events', async () => {
    const { call, media, events, exec, hide } = page();
    call('playSound', { id: 7, sound: 'first' });
    call('playSound', { id: 7, sound: 'second', loop: true });
    media[0].reject(new Error('aborted'));
    await Promise.resolve();
    assert.ok(media[0].released && !media[1].paused && media[1].loop);
    exec("window.stopSound('7')");
    assert.ok(media[1].released);
    call('play2DRadio', { url: 'local.ogg' });
    hide();
    assert.ok(media[2].released);
    assert.deepEqual(events, []);
});

test('listener, moving sources, attenuation, offsets and fade work through the 3D graph', () => {
    const { call, media, contexts, hide } = page();
    call('updatePlayerSoundPos', { px: 1, py: 2, pz: 3, ofx: 0, ofy: 0, ofz: -1, oux: 0, ouy: 1, ouz: 0 });
    assert.equal(contexts.length, 0);
    call('play3DSound', { id: 'ped_2', sound: 'lines/hello.wav', x: 3, y: 4, z: 5,
        volume: 0.3, maxDistance: 15, refDistance: 2, rolloffFactor: 1, startOffsetPercent: 20, fade: 500,
        pannerAttr: { panningModel: 'HRTF', distanceModel: 'inverse' } });
    const [ctx] = contexts, [audio] = media;
    const panner = audio.input.output, gain = panner.output;
    assert.equal(ctx.state, 'running');
    assert.deepEqual([ctx.listener.positionX.value, ctx.listener.forwardZ.value, ctx.listener.upY.value], [1, -1, 1]);
    assert.deepEqual([panner.positionX.value, panner.positionY.value, panner.positionZ.value], [3, 4, 5]);
    assert.deepEqual([panner.maxDistance, panner.refDistance, panner.rolloffFactor], [15, 2, 1]);
    assert.deepEqual([panner.panningModel, panner.distanceModel], ['HRTF', 'inverse']);
    assert.equal(gain.output, ctx.destination);
    audio.duration = 25;
    audio.onloadedmetadata();
    assert.equal(audio.currentTime, 5);
    audio.onplaying();
    assert.deepEqual([gain.gain.start, gain.gain.end], [[0, 3], [1, 3.5]]);
    call('updatePlayerSoundPos', { px: 11, py: 12, pz: 13 });
    assert.equal(ctx.listener.positionZ.value, 13);
    call('updateSoundPos', { id: 'ped_2', x: 9, y: 8, z: 7, hasLos: false });
    assert.deepEqual([panner.positionX.value, panner.positionY.value, panner.positionZ.value, audio.volume], [9, 8, 7, 0.15]);
    call('setMuted', { id: 'ped_2', mute: true });
    call('updateSoundPos', { id: 'ped_2', x: 9, y: 8, z: 7, hasLos: true });
    assert.equal(audio.volume, 0.3);
    assert.ok(audio.muted);
    call('setMuted', { id: 'ped_2', mute: false });
    assert.equal(audio.muted, false);
    hide();
    assert.ok(audio.input.disconnected && panner.disconnected && gain.disconnected);
    assert.equal(ctx.state, 'closed');
});

test('only explicitly listed media URLs load, radio volume and stop do not touch other tracks', () => {
    const { call, media, exec, policies } = page([url]);
    assert.equal(policies[0].httpEquiv, 'Content-Security-Policy');
    assert.match(policies[0].content, /media-src 'self' https:\/\/radio\.example\.org:8000$/u);
    for (const address of [url + '?extra', 'https://radio.example.org:8000/other', '//other.example.org', 'http://host/audio',
        '/absolute', '../up', './a/../up', '%2e%2e/a', 'a\\b', 'data:audio/wav,test', 'blob:test', 'file:///tmp/test']) {
        call('play2DRadio', { url: address });
        call('playSound', { id: 0, sound: address });
    }
    assert.equal(media.length, 0);
    call('playSound', { id: 'radio', sound: 'radio/click' });
    call('play2DRadio', { url, volume: 0 });
    assert.deepEqual([media[1].src, media[1].volume, media[1].crossOrigin], [url, 0, 'anonymous']);
    exec('window.volume2DRadio(0.25)');
    assert.equal(media[1].volume, 0.25);
    exec('window.stop2DRadio()');
    assert.ok(!media[0].paused && media[1].released);
});

test('media is local by default and the author cannot accidentally allow wildcard origins', () => {
    const { call, media, exec } = page();
    exec("play3DSound('invalid JSON')");
    call('play2DRadio', { url });
    assert.equal(media.length, 0);
    for (const input of ['https://*.example.org/', 'http://example.org/stream', 'https://user:secret@example.org/']) {
        assert.throws(() => page([input]), /explicit HTTPS/);
    }
});
