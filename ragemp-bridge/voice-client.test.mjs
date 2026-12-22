import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClientBridge } from './client.js';

function fixture(t) {
    const listeners = new Map(), assigned = new Map(), filters = new Set();
    const queued = [], warnings = [];
    class Player {
        static all = [];
        static streamedIn = [];
        valid = true;
        voiceSpatial = true;
        voiceDistanceAttenuation = true;
        constructor(remoteID) { this.remoteID = remoteID; Player.all.push(this); }
    }
    Player.local = new Player(1);
    const host = new Player(2), other = new Player(3);
    class AudioFilter {
        valid = true;
        calls = [];
        constructor() { filters.add(this); }
        destroy() {
            assert.ok(filters.delete(this));
            this.valid = false;
            for (const [id, filter] of assigned) if (filter === this) assigned.delete(id);
        }
    }
    for (const method of ['addBqfEffect', 'addPeakeqEffect', 'addVolumeEffect', 'addCompressor2Effect', 'addEcho4Effect']) {
        AudioFilter.prototype[method] = function (...args) { this.calls.push([method, ...args]); };
    }
    const mint = {
        Player, AudioFilter,
        Voice: {
            get inputDevice() { return 'device'; },
            set inputDevice(value) { queued.push(value); },
            outputDevice: 'speaker',
            muteInput: true,
        },
        VoiceConnectionState: { Connected: 2 },
        getVoiceConnectionState: () => 2,
        getVoiceFilter: id => assigned.get(id) ?? null,
        addVoiceFilter: (id, filter) => assigned.set(id, filter),
        on(name, callback) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(callback);
        },
        off(name, callback) { listeners.get(name)?.delete(callback); },
        onServer() {}, offServer() {}, everyTick() { return 1; }, clearEveryTick() {},
        setTimeout() { return 1; }, clearTimeout() {}, emitServer() {},
        logWarning: message => warnings.push(message),
        logError: message => assert.fail(message),
    };
    const mp = createClientBridge(mint, {});
    t.after(() => {
        mp.dispose();
        assert.ok([...listeners.values()].every(group => group.size === 0));
        assert.equal(filters.size, 0);
    });
    return { mp, mint, host, other, queued, warnings, filters, assigned,
        player: mp.players.atRemoteId(2), second: mp.players.atRemoteId(3),
        emit(name, player) { for (const callback of [...listeners.get(name)]) callback(player); } };
}

test('voice3d and automatic volume are independent and reset on disposal', t => {
    const { mp, player, host, second, other } = fixture(t);
    assert.equal(player.voice3d, true);
    player.voice3d = false;
    assert.equal(host.voiceSpatial, false);
    assert.equal(player.voiceAutoVolume, true);
    player.voiceAutoVolume = false;
    assert.equal(host.voiceDistanceAttenuation, false);
    assert.equal(second.voice3d, true);
    for (const invalid of [1, 0, '', null, undefined]) {
        assert.throws(() => { player.voice3d = invalid; }, /boolean/);
        assert.throws(() => { player.voiceAutoVolume = invalid; }, /boolean/);
    }
    host.voiceSpatial = true; // Another caller changed it.
    mp.dispose();
    assert.equal(host.voiceSpatial, true);
    assert.equal(host.voiceDistanceAttenuation, null);
    assert.equal(other.voiceDistanceAttenuation, true);
    assert.throws(() => { player.voice3d = true; }, /active bridge/);
});

test('voice filters map BASS priorities, bands, handle ownership and cleanup', t => {
    const { mp, host, player, second, assigned, filters, emit } = fixture(t);
    assert.throws(() => mp.players.local.setVoiceFx(9, 0), /remote/);
    assert.throws(() => player.setVoiceFx(2, 0), /not supported/);
    const bqf = player.setVoiceFx(65555, 10);
    const peak = player.setVoiceFx(65540, 0);
    assert.throws(() => second.setVoiceFxPeakEq(peak, {}), /handle/);
    assert.throws(() => player.setVoiceFxVolume(peak, {}), /handle/);
    player.setVoiceFxBQF(bqf, { lFilter: 1, fCenter: 900, fBandwidth: 0.86, lChannel: -1 });
    player.setVoiceFxPeakEq(peak, { lBand: 0, fCenter: 1200, fGain: 2 });
    player.setVoiceFxPeakEq(peak, { lBand: 1, fCenter: 1500, fGain: 5 });
    player.setVoiceFxPeakEq(peak, { lBand: 0, fCenter: 1800, fGain: 3 });
    const previous = assigned.get(2);
    assert.deepEqual(previous.calls, [
        ['addBqfEffect', 1, 900, 0, 0.86, 0, 0, ~10],
        ['addPeakeqEffect', 0, 1, 0, 1800, 3, ~0],
        ['addPeakeqEffect', 0, 1, 0, 1500, 5, ~0],
    ]);
    assert.equal(filters.size, 1);
    assert.throws(() => player.resetVoiceFx(peak), /individual reset/);
    player.resetVoiceFx(0);
    assert.notEqual(previous, assigned.get(2));
    assert.deepEqual(previous.calls, assigned.get(2).calls);
    player.removeVoiceFx(peak);
    assert.deepEqual(assigned.get(2).calls, previous.calls.slice(0, 1));
    player.resetVoiceFx(bqf);
    emit('gameEntityDestroy', host);
    assert.equal(filters.size, 1, 'stream out must preserve playback state');
    host.valid = false;
    emit('baseObjectRemove', host);
    assert.equal(filters.size, 0);
    assert.equal(assigned.size, 0);
    assert.throws(() => player.removeVoiceFx(bqf), /connected/);
});

test('voice FX checks DSP ranges and keeps the previous filter on a rejected edit', t => {
    const { mint, player, assigned, filters } = fixture(t);
    const volume = player.setVoiceFx(9, -1);
    player.setVoiceFxVolume(volume, { fTarget: 0.2 });
    const previous = assigned.get(2);
    assert.deepEqual(previous.calls, [['addVolumeEffect', 0.2, 0]]);
    const eq = player.setVoiceFx(65555, 1);
    for (const options of [{ lFilter: 9 }, { lFilter: 0, fCenter: NaN }, { lFilter: 7, fS: 0 },
        { lFilter: 1, fBandwidth: 0 }, { lFilter: 0, lChannel: 1 }]) {
        assert.throws(() => player.setVoiceFxBQF(eq, options));
    }
    assert.throws(() => player.setVoiceFxVolume(volume, { fTarget: 1, fTime: 1 }), /fades/);
    const assign = mint.addVoiceFilter;
    mint.addVoiceFilter = () => { throw new Error('resource unavailable'); };
    assert.throws(() => player.setVoiceFxVolume(volume, { fTarget: 1 }), /resource unavailable/);
    assert.equal(filters.size, 1);
    assert.equal(assigned.get(2), previous);
    mint.addVoiceFilter = assign;
    player.removeVoiceFx(eq);
    player.removeVoiceFx(volume);
    assert.equal(filters.size, 0);
    const external = new mint.AudioFilter();
    assigned.set(2, external);
    const gain = player.setVoiceFx(9, 0);
    assert.throws(() => player.setVoiceFxVolume(gain, {}), /different voice filter/);
    assert.equal(assigned.get(2), external);
    external.destroy();
});

test('voice compressor, echo and parametric EQ convert units and reject unsupported combinations', t => {
    const { player, assigned } = fixture(t);
    const compressor = player.setVoiceFx(1, 1);
    const echo = player.setVoiceFx(3, 1);
    const eq = player.setVoiceFx(7, 1);
    assert.throws(() => player.setVoiceFxCompressor(compressor, { fPredelay: 3 }), /pre-delay/);
    assert.throws(() => player.setVoiceFxEcho(echo, { fLeftDelay: 500, fRightDelay: 250 }), /asymmetric/);
    player.setVoiceFxCompressor(compressor, { fPredelay: 0, fGain: 4 });
    player.setVoiceFxEcho(echo, { fWetDryMix: 25, fFeedback: 20, fLeftDelay: 250, fRightDelay: 250 });
    player.setVoiceFxParamEq(eq, { fCenter: 500, fBandwidth: 18, fGain: 2 });
    assert.deepEqual(assigned.get(2).calls, [
        ['addCompressor2Effect', 4, -20, 3, 10, 200, ~1],
        ['addEcho4Effect', 0.75, 0.25, 0.2, 0.25, ~1],
        ['addPeakeqEffect', 0, 1.5, 0, 500, 2, ~1],
    ]);
});

test('reload before connection is skipped safely and can be retried without overriding mute or device selection', t => {
    const { mp, mint, queued, warnings } = fixture(t);
    const voice = mp.voiceChat;
    assert.throws(() => voice.cleanupAndReload(true, false, true), /partial voice reload/);
    for (const phase of [0, 1, 0]) {
        mint.getVoiceConnectionState = () => phase;
        assert.equal(voice.cleanupAndReload(true, true, true), false);
    }
    assert.equal(queued.length, 0);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /connected/);
    mint.getVoiceConnectionState = () => 2;
    voice.cleanupAndReload(true, true, true);
    assert.deepEqual(queued, ['device']);
    assert.equal(voice.muted, true);
    assert.equal(mint.Voice.outputDevice, 'speaker');
    mint.Voice = { get inputDevice() { throw new Error('private endpoint info'); } };
    assert.equal(voice.cleanupAndReload(true, true, true), false);
    assert.match(warnings[1], /not queued/);
    assert.doesNotMatch(warnings[1], /private endpoint/);
    delete mint.Voice;
    assert.equal(voice.cleanupAndReload(true, true, true), false);
    assert.equal(queued.length, 1);
    mp.dispose();
    assert.throws(() => voice.cleanupAndReload(true, true, true), /disposed/);
});

test('VAD and Speex report missing support once per member', t => {
    const { mp, warnings } = fixture(t);
    const voice = mp.voiceChat;
    for (let i = 0; i < 2; i++) {
        voice.minVad = 20;
        assert.equal(voice.minVad, undefined);
        assert.equal(voice.lastVad, undefined);
        assert.equal(voice.getPreprocessingParam(1), undefined);
        voice.setPreprocessingParam(0, 1);
    }
    assert.equal(warnings.length, 4);
    assert.ok(warnings.every(message => /VAD|Speex/.test(message)));
});
