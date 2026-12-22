import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceServer } from './voice-server.js';

function makeHost() {
    const channels = new Set();
    let failMute = false;
    let failCreate = false;
    class Player { valid = true; }
    class VoiceChannel {
        valid = true;
        players = new Set();
        muted = new Set();
        constructor(spatial, distance) {
            assert.equal(spatial, distance > 0);
            this.distance = distance;
            if (failCreate) throw new Error('channel creation rejected');
            channels.add(this);
        }
        addPlayer(player) { if (!player.valid) throw new Error('stale'); this.players.add(player); }
        removePlayer(player) {
            if (!player.valid) throw new Error('stale');
            this.players.delete(player);
            this.muted.delete(player);
        }
        mutePlayer(player) {
            if (failMute) throw new Error('mute failed');
            assert(this.players.has(player));
            this.muted.add(player);
        }
        destroy() { this.valid = false; channels.delete(this); }
    }
    return {
        mint: { Player, VoiceChannel }, channels,
        set failMute(value) { failMute = value; },
        set failCreate(value) { failCreate = value; },
        hears(listener, speaker) {
            // These are MiNT's routing rules: no channels means default proximity, muted members cannot speak.
            return channels.size === 0 || [...channels].some(channel => listener !== speaker
                && channel.players.has(listener) && channel.players.has(speaker) && !channel.muted.has(speaker));
        },
        disconnect(player) {
            player.valid = false;
            for (const channel of channels) { channel.players.delete(player); channel.muted.delete(player); }
        },
    };
}

test('voice is directed, shares one channel per speaker, and never restores proximity on last removal', () => {
    const host = makeHost();
    const { mint } = host;
    const [alice, bob, carol] = [new mint.Player(), new mint.Player(), new mint.Player()];
    const voice = createVoiceServer(mint, () => {});
    assert.equal(host.channels.size, 0);
    voice.enableVoiceTo(alice, bob);
    voice.enableVoiceTo(alice, carol);
    assert.equal(host.channels.size, 2);
    assert(host.hears(bob, alice));
    assert(host.hears(carol, alice));
    assert(!host.hears(alice, bob));
    assert(!host.hears(carol, bob));
    assert(!host.hears(bob, carol));
    assert.deepEqual(voice.voiceListeners(alice), [bob, carol]);
    voice.enableVoiceTo(alice, bob);
    assert.equal(host.channels.size, 2);
    voice.enableVoiceTo(bob, alice);
    assert(host.hears(alice, bob));
    voice.disableVoiceTo(alice, bob);
    assert(!host.hears(bob, alice));
    assert(host.hears(alice, bob));
    host.disconnect(carol);
    voice.disconnect(carol);
    assert.deepEqual(voice.voiceListeners(alice), []);
    assert.equal(host.channels.size, 2);
    host.disconnect(bob);
    voice.disconnect(bob);
    assert.equal(host.channels.size, 1);
    assert(!host.hears(alice, bob));
    assert.throws(() => voice.enableVoiceTo(alice, alice), /own voice listener/);
    assert.throws(() => voice.enableVoiceTo(alice, bob), /connected/);
    voice.dispose();
    voice.dispose();
    assert.equal(host.channels.size, 0);
});

test('spatial speech and phone routes overlap, recover from failure and close independently', () => {
    const host = makeHost();
    const { mint, channels } = host;
    const [speaker, listener, other] = [new mint.Player(), new mint.Player(), new mint.Player()];
    const voice = createVoiceServer(mint, () => {});
    for (const invalid of [-1, NaN, Infinity, '10', null]) {
        assert.throws(() => voice.enableVoiceTo(speaker, listener, invalid), /distance/);
    }
    assert.equal(channels.size, 0);
    voice.enableVoiceTo(speaker, listener, 10);
    voice.enableVoiceTo(speaker, other, 10);
    assert.deepEqual([...channels].map(channel => channel.distance), [0, 10]);
    host.failMute = true;
    assert.throws(() => voice.enableVoiceTo(speaker, listener), /mute failed/);
    host.failMute = false;
    assert.equal(channels.size, 2);
    voice.enableVoiceTo(speaker, listener);
    assert.deepEqual(voice.voiceListeners(speaker), [listener, other]);
    assert.equal(channels.size, 3);
    assert(!host.hears(speaker, listener));
    voice.disableVoiceTo(speaker, listener);
    assert.equal(channels.size, 2);
    assert(host.hears(listener, speaker));
    voice.disableVoiceTo(speaker, listener, 10);
    assert(!host.hears(listener, speaker));
    voice.enableVoiceTo(speaker, other);
    host.disconnect(other);
    voice.disconnect(other);
    assert.equal(channels.size, 1);
    voice.enableVoiceTo(speaker, listener, 10);
    voice.enableVoiceTo(speaker, listener);
    host.disconnect(speaker);
    voice.disconnect(speaker);
    assert.equal(channels.size, 1);
    voice.dispose();
    assert.equal(channels.size, 0);
});

test('voice rolls back failed routes and preserves active routes on subsequent errors', () => {
    const host = makeHost();
    const { mint } = host;
    const [alice, bob, carol] = [new mint.Player(), new mint.Player(), new mint.Player()];
    let disposed = false;
    const voice = createVoiceServer(mint, () => { if (disposed) throw new Error('disposed'); });
    host.failCreate = true;
    assert.throws(() => voice.enableVoiceTo(alice, bob), /creation rejected/);
    assert.equal(host.channels.size, 0);
    host.failCreate = false;
    host.failMute = true;
    assert.throws(() => voice.enableVoiceTo(alice, bob), /mute failed/);
    assert.equal(host.channels.size, 0);
    host.failMute = false;
    voice.enableVoiceTo(alice, bob);
    host.failMute = true;
    assert.throws(() => voice.enableVoiceTo(alice, carol), /mute failed/);
    assert.deepEqual(voice.voiceListeners(alice), [bob]);
    assert(host.hears(bob, alice));
    assert(!host.hears(alice, carol));
    assert(!host.hears(bob, carol));
    voice.disableVoiceTo(alice, bob);
    assert.equal(host.channels.size, 1);
    assert(!host.hears(bob, alice));
    voice.disableVoiceTo(alice, carol);
    voice.dispose();
    disposed = true;
    assert.throws(() => voice.enableVoiceTo(alice, bob), /disposed/);
    assert.throws(() => voice.voiceListeners(alice), /disposed/);
});
