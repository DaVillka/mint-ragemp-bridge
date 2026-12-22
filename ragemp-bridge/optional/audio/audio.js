(() => {
    'use strict';

    const streams = new Set();
    const origins = new Set();
    const files = new Map();
    const local = path => typeof path === 'string'
        && path.split('/').every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part));
    for (const { dataset, content } of document.querySelectorAll('meta[name="audio-file"]')) {
        if (!local(dataset.sound) || !local(content) || files.has(dataset.sound)) {
            throw new Error('audio-file requires a unique sound name and a local file path');
        }
        files.set(dataset.sound, content);
    }
    for (const { content } of document.querySelectorAll('meta[name="audio-url"]')) {
        const url = new URL(content);
        if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.hostname.includes('*')) {
            throw new Error('audio-url requires an explicit HTTPS media URL');
        }
        streams.add(url.href);
        origins.add(url.origin);
    }
    // Keep redirected media on the configured origins. Only the local page runs scripts.
    const policy = document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "base-uri 'none'; object-src 'none'; frame-src 'none'; script-src-elem 'self'; media-src 'self' "
        + [...origins].join(' ');
    document.head.appendChild(policy);

    function source(name) {
        if (typeof name !== 'string' || !name) return;
        if (streams.has(name)) return name;
        const key = name.replace(/^\.\//u, '');
        const path = files.get(key) ?? key;
        if (!local(path)) return;
        const file = /\.[^/]*$/u.test(path) ? path : path + '.ogg';
        return new URL('assets/' + file, document.baseURI).href;
    }

    const tracks = new Map();
    const radio = Symbol('radio');
    let context;
    let listener;
    let closed = false;

    function data(value) {
        if (typeof value === 'string') {
            try { value = JSON.parse(value); }
            catch { return; }
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    }
    function key(id) {
        if ((typeof id === 'string' && id) || Number.isFinite(id)) return String(id);
    }
    function volume(value) {
        if (!Number.isFinite(value)) return 1;
        return Math.max(0, Math.min(1, value > 1 ? value / 100 : value));
    }
    function vector(node, prefix, x, y, z) {
        if (![x, y, z].every(Number.isFinite)) return;
        node[prefix + 'X'].value = x;
        node[prefix + 'Y'].value = y;
        node[prefix + 'Z'].value = z;
    }
    function moveListener() {
        if (!listener || !context) return;
        const { px, py, pz, ofx, ofy, ofz, oux, ouy, ouz } = listener;
        vector(context.listener, 'position', px, py, pz);
        vector(context.listener, 'forward', ofx, ofy, ofz);
        vector(context.listener, 'up', oux, ouy, ouz);
    }

    function spatial(track, options) {
        if (!context) {
            context = new AudioContext();
            moveListener();
        }
        const { media, nodes } = track;
        const panner = track.panner = context.createPanner();
        nodes.push(panner);
        const attr = options.pannerAttr;
        panner.panningModel = attr?.panningModel === 'HRTF' ? 'HRTF' : 'equalpower';
        panner.distanceModel = ['linear', 'inverse', 'exponential'].includes(attr?.distanceModel)
            ? attr.distanceModel : 'linear';
        const { refDistance, maxDistance, rolloffFactor } = options;
        panner.refDistance = Number.isFinite(refDistance) && refDistance > 0 ? refDistance : 1;
        panner.maxDistance = Math.max(panner.refDistance + 0.001, Number.isFinite(maxDistance) ? maxDistance : 10);
        const rolloff = Number.isFinite(rolloffFactor) ? Math.max(0, rolloffFactor) : 1;
        panner.rolloffFactor = panner.distanceModel === 'linear' ? Math.min(1, rolloff) : rolloff;
        vector(panner, 'position', options.x, options.y, options.z);
        const input = context.createMediaElementSource(media);
        nodes.push(input);
        input.connect(panner);
        if (Number.isFinite(options.fade) && options.fade > 0) {
            const gain = context.createGain();
            nodes.push(gain);
            gain.gain.value = 0;
            media.onplaying = () => {
                media.onplaying = null;
                const now = context.currentTime;
                gain.gain.setValueAtTime(0, now);
                gain.gain.linearRampToValueAtTime(1, now + options.fade / 1000);
            };
            panner.connect(gain);
            gain.connect(context.destination);
        } else panner.connect(context.destination);
    }

    function stop(id, notify = false) {
        const track = tracks.get(id);
        if (!track) return;
        tracks.delete(id);
        const { media, nodes } = track;
        media.onended = media.onerror = media.onloadedmetadata = media.onplaying = null;
        media.pause();
        for (const node of nodes) node.disconnect();
        media.removeAttribute('src');
        media.load();
        if (notify && id !== radio) window.mp?.trigger('sounds.trigger', 'onEnd', track.id);
    }
    function play(value, mode) {
        const options = data(value);
        if (closed || !options) return;
        const id = mode === 'radio' ? radio : key(options.id);
        if (id === undefined) return;
        const url = source(id === radio ? options.url : options.sound);
        stop(id);
        if (!url) {
            console.warn('Audio source rejected. Check the relative path or audio-url list.');
            if (id !== radio) window.mp?.trigger('sounds.trigger', 'onEnd', options.id);
            return;
        }
        const media = new Audio();
        const track = { id: options.id, media, volume: volume(options.volume), nodes: [] };
        tracks.set(id, track);
        // A delayed failure from the old play() must not stop a replacement with the same ID.
        const finish = () => { if (tracks.get(id) === track) stop(id, true); };
        const fail = error => {
            if (tracks.get(id) !== track) return;
            const source = streams.has(url) ? 'external stream' : new URL(url).pathname;
            const reason = media.error ? `MediaError ${media.error.code}` : error?.name ?? 'unknown error';
            console.warn(`Audio playback failed for ${source} (${reason}).`);
            finish();
        };
        try {
            media.onended = finish;
            media.onerror = fail;
            media.volume = track.volume;
            media.loop = options.loop === true;
            if (streams.has(url)) media.crossOrigin = 'anonymous';
            if (mode === '3d') spatial(track, options);
            const offset = options.startOffsetPercent;
            if (Number.isFinite(offset) && offset > 0) {
                media.onloadedmetadata = () => {
                    if (Number.isFinite(media.duration)) media.currentTime = media.duration * Math.min(1, offset / 100);
                };
            }
            media.src = url;
            if (mode === '3d' && context.state === 'suspended') context.resume().catch(fail);
            media.play().catch(fail);
        } catch (error) { fail(error); }
    }

    Object.assign(window, {
        playSound: value => play(value, '2d'),
        play3DSound: value => play(value, '3d'),
        stopSound: id => stop(key(id)),
        play2DRadio: value => play(value, 'radio'),
        stop2DRadio: () => stop(radio),
        volume2DRadio(value) {
            const track = tracks.get(radio);
            if (track && Number.isFinite(value)) track.media.volume = volume(value);
        },
        updatePlayerSoundPos(value) {
            listener = data(value);
            moveListener();
        },
        updateSoundPos(value) {
            const options = data(value);
            const track = tracks.get(key(options?.id));
            if (!track?.panner) return;
            vector(track.panner, 'position', options.x, options.y, options.z);
            if (typeof options.hasLos === 'boolean') track.media.volume = track.volume * (options.hasLos ? 1 : 0.5);
        },
        setMuted(value) {
            const options = data(value);
            const track = tracks.get(key(options?.id));
            if (track && typeof options.mute === 'boolean') track.media.muted = options.mute;
        },
    });

    window.addEventListener('pagehide', () => {
        closed = true;
        for (const id of tracks.keys()) stop(id);
        context?.close();
        context = undefined;
    }, { once: true });
})();
