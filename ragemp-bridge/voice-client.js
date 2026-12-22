import { unsupported } from './shared.js';

export const voiceMigrations = Object.freeze({
    minVad: 'VAD threshold unavailable. Keep push-to-talk and mute controls in MiNT.',
    lastVad: 'VAD unavailable. Player.micLevel measures signal level, not speech probability.',
    getPreprocessingParam: 'MiNT uses WebRTC audio processing and cannot read Speex settings.',
    setPreprocessingParam: 'Speex setting skipped. MiNT uses WebRTC audio processing.',
});

// RAGE BASS effect IDs. MiNT publishes one AudioFilter per remote speaker.
const effectTypes = new Map([
    [1, 'Compressor'], [3, 'Echo'], [7, 'ParamEq'], [9, 'Volume'], [65540, 'PeakEq'], [65555, 'BQF'],
]);
const maxEffects = 32;

function range(name, value, min, max, integer = false) {
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
        throw new RangeError(`Voice effect ${name} must be ${min}..${max}${integer ? ' (integer)' : ''}`);
    }
    return value;
}

function parameters(type, p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new TypeError('Expected voice effect parameters');
    const number = (key, min, max, fallback) => range(key, p[key] === undefined ? fallback : p[key], min, max);
    switch (type) {
        case 'Volume':
            if (number('fTime', 0, Infinity, 0) !== 0) return unsupported('voice volume fades', 'use fTime: 0');
            return ['addVolumeEffect', number('fTarget', 0, 16, 1)];
        case 'Compressor':
            if (number('fPredelay', 0, 4, 4) !== 0) return unsupported('voice compressor pre-delay', 'use fPredelay: 0');
            return ['addCompressor2Effect', number('fGain', -60, 60, 0), number('fThreshold', -60, 0, -20),
                number('fRatio', 1, 100, 3), number('fAttack', 0.01, 500, 10), number('fRelease', 50, 3000, 200)];
        case 'Echo': {
            const delay = number('fLeftDelay', 1, 2000, 333);
            if (number('fRightDelay', 1, 2000, 333) !== delay || (p.lPanDelay !== undefined
                && p.lPanDelay !== 0 && p.lPanDelay !== false)) {
                return unsupported('asymmetric voice echo', 'use equal delays and no pan');
            }
            const wet = number('fWetDryMix', 0, 100, 0) / 100;
            return ['addEcho4Effect', 1 - wet, wet, number('fFeedback', 0, 95, 0) / 100, delay / 1000];
        }
        case 'ParamEq':
            return ['addPeakeqEffect', 0, number('fBandwidth', 1, 36) / 12, 0,
                number('fCenter', 80, 16000), number('fGain', -15, 15)];
        case 'PeakEq':
        case 'BQF': {
            if (p.lChannel !== undefined && p.lChannel !== -1) return unsupported('voice EQ channel mask', 'use lChannel: -1');
            const peak = type === 'PeakEq';
            const selector = peak ? 6 : range('lFilter', p.lFilter, 0, 8, true);
            const center = number('fCenter', 1, 20000, peak ? 1000 : 200);
            const gain = number('fGain', -15, 15, 0);
            const width = number('fBandwidth', 0, 10, 1);
            const q = number('fQ', 0, 32, 0);
            if ((width && width < 0.1) || width >= 10 || (q && q < 0.1) || (selector < 7 && !width && !q)) {
                throw new RangeError('Invalid voice EQ bandwidth or Q');
            }
            // BASS selects a band by index. Each independent band maps to one MiNT biquad section.
            if (peak) return ['addPeakeqEffect', 0, width, q, center, gain];
            const slope = number('fS', 0, 1, 0);
            if ((selector >= 7 || slope) && slope < 0.1) throw new RangeError('Invalid voice EQ slope');
            return ['addBqfEffect', selector, center, gain, width, q, slope];
        }
    }
}

export function createPlayerVoice(mint) {
    const players = new Map();
    let nextHandle = 1;
    let disposed = false;

    function check(host) {
        if (disposed || !host.valid) throw new Error('Voice requires a connected player and active bridge');
    }

    function stateFor(host) {
        if (!players.has(host)) {
            if (!players.size) mint.on('baseObjectRemove', release);
            players.set(host, { modes: new Map(), effects: new Map(), filter: null });
        }
        return players.get(host);
    }

    function release(host) {
        const state = players.get(host);
        if (!state) return;
        players.delete(host);
        if (!players.size) mint.off('baseObjectRemove', release);
        // Destroying a filter also removes only assignments still using it.
        if (state.filter?.valid) state.filter.destroy();
        if (host.valid) {
            for (const [key, value] of state.modes) {
                if (host[key] === value) host[key] = null;
            }
        }
    }

    // Publish a fully configured replacement. A failed edit leaves the current chain audible.
    function publish(host, state, effects) {
        const current = mint.getVoiceFilter(host.remoteID);
        if (current && current !== state.filter) throw new Error('This player already has a different voice filter');
        const nodes = [...effects.values()].flatMap(effect => [...effect.bands.values()]);
        if (nodes.length > maxEffects || nodes.filter(node => node[0] === 'addEcho4Effect').length > 2) {
            throw new RangeError('MiNT supports 32 voice effects including at most two echoes');
        }
        const previous = state.filter;
        const filter = nodes.length ? new mint.AudioFilter('mint:ragemp:voice:' + host.remoteID) : null;
        if (filter) {
            try {
                for (const [method, ...args] of nodes) filter[method](...args);
                mint.addVoiceFilter(host.remoteID, filter);
            } catch (error) {
                filter.destroy();
                throw error;
            }
        }
        state.filter = filter;
        state.effects = effects;
        if (previous?.valid) previous.destroy();
    }

    function effectFor(host, handle, type) {
        check(host);
        const effect = players.get(host)?.effects.get(handle);
        if (!effect || (type && type !== effect.type)) throw new Error('Invalid voice effect handle or type for this player');
        return effect;
    }

    function install(target, host) {
        for (const [name, key] of [['voice3d', 'voiceSpatial'], ['voiceAutoVolume', 'voiceDistanceAttenuation']]) {
            const requireMode = () => {
                check(host);
                if (!(key in host)) unsupported('player.' + name, 'update MiNT or select a spatial channel on the server');
            };
            Object.defineProperty(target, name, {
                enumerable: true,
                get() { requireMode(); return host[key]; },
                set(value) {
                    requireMode();
                    if (typeof value !== 'boolean') throw new TypeError(name + ' must be boolean');
                    const state = stateFor(host);
                    host[key] = value;
                    state.modes.set(key, value);
                },
            });
        }
        target.setVoiceFx = (type, priority) => {
            check(host);
            if (host === mint.Player.local || !Number.isInteger(host.remoteID) || host.remoteID <= 0) {
                throw new TypeError('Voice effects require a remote player');
            }
            if (!effectTypes.has(type)) return unsupported('voice effect type', 'use 1, 3, 7, 9, 65540 or 65555');
            if (!mint.AudioFilter || !mint.getVoiceFilter || !mint.addVoiceFilter) return unsupported('MiNT voice filters');
            range('priority', priority, -0x80000000, 0x7fffffff, true);
            const state = stateFor(host);
            if (state.effects.size >= maxEffects) throw new RangeError('Too many voice effects');
            const handle = nextHandle++;
            // MiNT sorts ascending. Complement reverses the entire signed int32 priority range.
            state.effects.set(handle, { type: effectTypes.get(type), priority: ~priority, bands: new Map() });
            return handle;
        };
        for (const type of effectTypes.values()) {
            target['setVoiceFx' + type] = (handle, settings) => {
                const effect = effectFor(host, handle, type);
                const node = parameters(type, settings);
                const band = type === 'PeakEq' ? range('lBand', settings.lBand ?? 0, 0, 31, true) : 0;
                const state = players.get(host);
                const bands = new Map(effect.bands).set(band, [...node, effect.priority]);
                publish(host, state, new Map(state.effects).set(handle, { ...effect, bands }));
            };
        }
        target.removeVoiceFx = handle => {
            const effect = effectFor(host, handle);
            const state = players.get(host);
            if (!effect.bands.size) { state.effects.delete(handle); return; }
            const remaining = new Map(state.effects);
            remaining.delete(handle);
            publish(host, state, remaining);
        };
        target.resetVoiceFx = handle => {
            check(host);
            if (handle !== undefined && handle !== 0) {
                const effect = effectFor(host, handle);
                if (!effect.bands.size) return;
                if ([...players.get(host).effects.values()].some(other => other !== effect && other.bands.size)) {
                    return unsupported('individual reset in a chain', 'use resetVoiceFx(0) for the full filter');
                }
            }
            const state = players.get(host);
            if (state?.filter) publish(host, state, state.effects);
        };
    }
    return {
        install,
        dispose() {
            disposed = true;
            for (const host of players.keys()) {
                try { release(host); }
                catch (error) { mint.logError(`RAGE voice cleanup: ${error?.message ?? error}`); }
            }
        },
    };
}
