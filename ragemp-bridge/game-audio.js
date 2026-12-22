// GTA's default player mask for script banks is AUD_NET_ALL_PLAYERS.
const allPlayers = -1;

export function installGameAudio(game, { named }) {
  const { audio, weapon } = game;
  for (const name of ['requestAmbientAudioBank', 'requestMissionAudioBank', 'requestScriptAudioBank']) {
    audio[name] = (bank, overNetwork = false, playerBits = allPlayers) =>
      named(name, [bank, overNetwork, playerBits]);
  }
  for (const name of ['hintAmbientAudioBank', 'hintScriptAudioBank']) {
    audio[name] = (bank, overNetwork = false, playerBits = allPlayers) => {
      named(name, [bank, overNetwork, playerBits]);
    };
  }

  audio.isAlarmPlayer = alarm => named('isAlarmPlaying', [alarm]);
  audio.releasedNamedScriptAudioBank = bank => named('releaseNamedScriptAudioBank', [bank]);
  audio.stopCurrentPlayerAmbientSpeech = ped => named('stopCurrentPlayingAmbientSpeech', [ped]);
  audio.setEmitterRadioStation = (emitter, station) => named('setEmitterRadioStation', [emitter, station]);
  audio.playPain = (reason, rawDamage = 0, syncOverNetwork = false) => {
    named('playPain', [named('playerPedId', []), reason, rawDamage, syncOverNetwork]);
  };
  // NativeDB lists both legacy names explicitly. The headset alias writes a scene variable.
  audio.getPlayerHeadsetSoundAlternate = (name, value) => named('setVariableOnSynchSceneAudio', [name, value]);
  audio.specialFrontendEqual = (x, y, z) => named('playStreamFromPosition', [x, y, z]);
  audio.registerScriptWithAudio = (inCharge = false) => {
    // GTA declares a bool here, while the MiNT native takes an integer.
    named('registerScriptWithAudio', [typeof inCharge === 'boolean' ? Number(inCharge) : inCharge]);
  };
  audio.prepareSynchronizedAudioEvent = (event, startOffsetMs) => {
    named('prepareSynchronizedAudioEvent', [event, startOffsetMs]);
  };
  weapon.setFlashLightFadeDistance = distance => {
    named('setFlashLightFadeDistance', [distance]);
  };
}
