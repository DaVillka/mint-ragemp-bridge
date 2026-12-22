import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';

function recordGame() {
  const calls = [];
  const game = createGameApi({
    invoke(hash, ...args) {
      const [name, result] = nativeMap[hash];
      calls.push([name, ...args]);
      if (name === 'playerPedId') return 17;
      if (result === 'Bool') return args[0] !== 'loading';
    },
  }, value => value?.scriptID ?? value);
  return { calls, game };
}

test('audio banks pass GTA defaults, preserve readiness and discard hint results', () => {
  const { calls, game: { audio } } = recordGame();
  for (const name of ['requestAmbientAudioBank', 'requestMissionAudioBank', 'requestScriptAudioBank']) {
    assert.equal(audio[name]('loading', false), false);
    assert.equal(audio[name]('ready', true), true);
    assert.deepEqual(calls.splice(0), [[name, 'loading', false, -1], [name, 'ready', true, -1]]);
  }
  for (const name of ['hintAmbientAudioBank', 'hintScriptAudioBank']) {
    assert.equal(audio[name]('bank', 1), undefined);
    assert.deepEqual(calls.pop(), [name, 'bank', true, -1]);
  }
  audio.requestScriptAudioBank('local');
  audio.requestScriptAudioBank('subset', true, 5);
  audio.releasedNamedScriptAudioBank('local');
  assert.deepEqual(calls, [
    ['requestScriptAudioBank', 'local', false, -1],
    ['requestScriptAudioBank', 'subset', true, 5],
    ['releaseNamedScriptAudioBank', 'local'],
  ]);
});

test('legacy audio names use the alarm, ped and synchronized scene natives', () => {
  const { calls, game: { audio } } = recordGame();
  assert.equal(audio.isAlarmPlayer('alarm'), true);
  audio.stopCurrentPlayerAmbientSpeech({ scriptID: 73 });
  audio.registerScriptWithAudio(true);
  audio.registerScriptWithAudio(0);
  assert.equal(audio.prepareSynchronizedAudioEvent('scene', 250), undefined);
  audio.getPlayerHeadsetSoundAlternate('INOUT', 0.75);
  audio.specialFrontendEqual(1, 2, 3);
  assert.deepEqual(calls, [
    ['isAlarmPlaying', 'alarm'],
    ['stopCurrentPlayingAmbientSpeech', 73],
    ['registerScriptWithAudio', 1],
    ['registerScriptWithAudio', 0],
    ['prepareSynchronizedAudioEvent', 'scene', 250],
    ['setVariableOnSynchSceneAudio', 'INOUT', 0.75],
    ['playStreamFromPosition', 1, 2, 3],
  ]);
});

test('pain uses the current local ped and emitter radio preserves both names', () => {
  const { calls, game: { audio } } = recordGame();
  audio.playPain(6);
  audio.playPain(7, 2.5, 0);
  audio.playPain(8, 10, 1);
  audio.setEmitterRadioStation('emitter', 'station');
  assert.deepEqual(calls, [
    ['playerPedId'], ['playPain', 17, 6, 0, false],
    ['playerPedId'], ['playPain', 17, 7, 2.5, false],
    ['playerPedId'], ['playPain', 17, 8, 10, true],
    ['setEmitterRadioStation', 'emitter', 'station'],
  ]);
});

test('flashlight distance uses the void RAGE contract and shares game disposal checks', () => {
  const { calls, game } = recordGame();
  assert.equal(game.weapon.setFlashLightFadeDistance(23.5), undefined);
  game.dispose();
  assert.throws(() => game.weapon.setFlashLightFadeDistance(1), /disposed/);
  assert.throws(() => game.audio.requestScriptAudioBank('bank', true), /disposed/);
  assert.deepEqual(calls, [['setFlashLightFadeDistance', 23.5]]);
});
