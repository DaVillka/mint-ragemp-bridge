/*
 * RAGE namespace aliases were checked against ragemp-fivem-bridge at
 * 4f500e3230bf540b5c75fa31db12ccd6deb55507 (packages/client/src/Game).
 * No FiveM runtime implementation is used.
 *
 * MIT License
 * Copyright (c) 2026 ragemp-fivem-bridge contributors
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { nativeMap } from './native-map.generated.js';
import { installNativeAliases } from './native-aliases.generated.js';
import { installGameAudio } from './game-audio.js';
import { installGameHud } from './game-hud.js';
import { installGamePhysics } from './game-physics.js';
import { installGameWorld } from './game-world.js';
import { createInvoker, normalizeNativeHash, rageTrailingFlag, isTextEntryAlias } from './invoker.js';
import { Vector3, unsupported, createMigrationWarnings, skipVehicleExplosion, vehicleExplosionMethods } from './shared.js';

export { normalizeNativeHash } from './invoker.js';

const byName = new Map(Object.entries(nativeMap).map(([hash, entry]) => [entry[0], hash]));

export function createGameApi(natives, unwrap = value => value, schedule, mint, entityFromHandle = value => value,
  warn = createMigrationWarnings(mint, 'client'), missionTrains) {
  const invoker = createInvoker(natives, unwrap);
  const hashCache = new Map();
  const gxtKeys = new Set();
  const minimapComponents = new Set();
  let disposed = false;
  const check = () => { if (disposed) throw new Error('Game API is disposed'); };
  const host = (name, ...args) => {
    check();
    if (typeof mint?.[name] !== 'function') return unsupported(`MiNT ${name}`);
    return mint[name](...args);
  };

  function call(hash, args, expectedResult) {
    check();
    const entry = nativeMap[hash];
    if (!entry) throw new Error(`mp.game native ${hash} is outside the MiNT native allowlist.`);
    const [name, result, parameters] = entry;
    if (expectedResult && result !== expectedResult) {
      throw new TypeError(`mp.game native ${name} returns ${result}, not ${expectedResult}.`);
    }
    if (args.length !== parameters.length) {
      const flag = rageTrailingFlag(name, parameters, args.length);
      if (flag === undefined) {
        throw new TypeError(`mp.game native ${name} expects ${parameters.length} arguments, received ${args.length}.`);
      }
      args = [...args, flag];
    }
    const outputs = [];
    const values = args.map((value, index) => {
      let kind = parameters[index];
      if (kind.endsWith('*')) {
        // RAGE references are [initialValue], with [[x, y, z]] for vectors:
        // https://wiki.rage.mp/wiki/Globals::invoke
        const slot = Array.isArray(value) && Object.getOwnPropertyDescriptor(value, '0');
        if (value?.length !== 1 || !slot?.writable) {
          throw new TypeError(`mp.game native ${name} argument ${index + 1} requires a writable single-element output reference.`);
        }
        // MiNT allocates independent output slots, so shared pointer identity cannot be preserved.
        if (outputs.some(output => output.reference === value)) {
          throw new TypeError(`mp.game native ${name} cannot alias the same output reference across arguments.`);
        }
        kind = kind.slice(0, -1);
        outputs.push({ reference: value, kind });
        value = slot.value;
        if (value == null || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
          throw new TypeError(`mp.game native ${name} output reference requires an initial ${kind} value; raw buffers are not supported.`);
        }
        if (kind === 'Vector3') {
          if (!Array.isArray(value) || value.length !== 3) {
            throw new TypeError(`mp.game native ${name} Vector3 output reference must contain [x, y, z].`);
          }
          value = new Vector3(value);
        }
      }
      // RAGE native calls commonly use 0/1 flags; keep all other host strict checks enabled.
      if (kind === 'Bool' && (value === 0 || value === 1)) return Boolean(value);
      if (kind === 'Hash' && Number.isInteger(value) && value >= -0x80000000 && value < 0) {
        return value >>> 0;
      }
      return value;
    });
    if (Object.hasOwn(vehicleExplosionMethods, name)) {
      if (name === 'setVehicleTimedExplosion') values[1] = unwrap(values[1]);
      return skipVehicleExplosion(warn, vehicleExplosionMethods[name], unwrap(values[0]), ...values.slice(1));
    }
    // Legacy mood scripts pass a null dictionary pointer as 0, including through mp.game.invoke.
    if (name === 'setFacialIdleAnimOverride' && values[2] === 0) values[2] = null;
    let value = invoker.invoke(hash, ...values);
    if (outputs.length) {
      if (!Array.isArray(value) || value.length !== outputs.length + 1) {
        throw new TypeError(`mp.game native ${name} returned an invalid MiNT output tuple.`);
      }
      const converted = outputs.map((output, index) => output.kind === 'Vector3'
        ? new Vector3(value[index + 1]).toArray() : value[index + 1]);
      for (let index = 0; index < outputs.length; index++) outputs[index].reference[0] = converted[index];
      value = value[0];
    }
    return result === 'Vector3' ? new Vector3(value.x, value.y, value.z) : value;
  }

  function invoke(hash, args, result) {
    // ADD_TEXT_ENTRY is a short client extension, not a 64-bit GTA command.
    if (isTextEntryAlias(hash)) {
      check();
      if (result) throw new TypeError('ADD_TEXT_ENTRY returns Void');
      if (args.length !== 2 || args.some(value => typeof value !== 'string')) {
        throw new TypeError('ADD_TEXT_ENTRY expects a label and text');
      }
      return game.gxt.set(...args);
    }
    return call(normalizeNativeHash(hash), args, result);
  }

  function named(name, args) {
    const hash = byName.get(name);
    if (!hash) throw new Error(`mp.game native ${name} is outside the MiNT native allowlist.`);
    return call(hash, args);
  }

  function joaat(text) {
    check();
    if (typeof text !== 'string' || text.length > 256) return named('getHashKey', [text]);
    if (hashCache.has(text)) return hashCache.get(text);
    // Cache the genuine GTA result without changing its string normalization or validation.
    const value = named('getHashKey', [text]);
    if (hashCache.size === 256) hashCache.delete(hashCache.keys().next().value);
    hashCache.set(text, value);
    return value;
  }

  const game = {
    invoke: (hash, ...args) => invoke(hash, args),
    invokeFloat: (hash, ...args) => invoke(hash, args, 'Float'),
    invokeString: (hash, ...args) => invoke(hash, args, 'String'),
    invokeVector3: (hash, ...args) => invoke(hash, args, 'Vector3'),
    joaat: text => Array.isArray(text) ? text.map(joaat) : joaat(text),
  };
  installNativeAliases(game, call);
  game.gameplay = game.misc;
  game.controls = game.pad;
  game.time = game.clock;
  game.ui = game.hud;
  game.ai = game.task;
  game.rope = game.physics;
  Object.defineProperty(game.time, 'serverTickCount', {
    enumerable: true, get: () => host('getNetTime'),
  });
  let defaultEngineBehaviour = true;
  Object.defineProperty(game.vehicle, 'defaultEngineBehaviour', {
    enumerable: true,
    get() { check(); return defaultEngineBehaviour; },
    set(value) {
      check();
      if (typeof value !== 'boolean') throw new TypeError('defaultEngineBehaviour must be boolean');
      if (value === defaultEngineBehaviour) return;
      host('toggleVehicleEngineAutoStart', value);
      defaultEngineBehaviour = value;
    },
  });
  // These RAGE paths are missing from the generated namespaces. Keep the same
  // catalogue checks (including handle conversion) as the generated aliases.
  for (const [group, methods] of Object.entries({
    audio: ['clearAmbientZoneListState', 'interruptConversation', 'overrideUnderwaterStream',
      'prepareSynchronizedAudioEventForScene', 'setAmbientZoneListState', 'setVariableOnSound'],
    cam: ['createCinematicShot'],
    decisionevent: ['blockDecisionMakerEvent', 'clearDecisionMakerEventResponse',
      'isShockingEventInSphere', 'removeAllShockingEvents', 'unblockDecisionMakerEvent'],
    dlc1: ['getDlcVehicleFlags', 'getDlcVehicleModel', 'getNumDlcWeaponComponents'],
    dlc2: ['isDlcPresent'],
    entity: ['removeModelHide'],
    gameplay: ['areStringsEqual', 'getAngleBetween2dVectors', 'getHeadingFromVector2d',
      'clearArea', 'clearAreaOfCops', 'clearAreaOfPeds', 'clearAreaOfProjectiles',
      'isProjectileTypeInAngledArea', 'overrideSaveHouse'],
    graphics: ['drawDebugText2d', 'setDrawOrigin', 'startParticleFxNonLoopedAtCoord'],
    mobile: ['setMobilePhoneRotation'],
    pathfind: ['disableNavmeshInArea', 'loadAllPathNodes'],
    ped: ['isCopPedInArea3d'],
    ui: ['setGpsFlags', 'setMinimapComponent'],
    vehicle: ['isCopVehicleInArea3d', 'removeVehiclesFromGeneratorsInArea'],
  })) {
    const namespace = game[group] ??= {};
    for (const name of methods) namespace[name] = (...args) => named(name, args);
  }
  // Script bit operations take a 32-bit value. Keep the signed result even
  // when a mod passes the bit pattern as an unsigned hash.
  function bitValue(value) {
    if (!Number.isInteger(value) || value < -0x80000000 || value > 0xffffffff) {
      throw new RangeError('Expected a 32-bit integer');
    }
    return value;
  }
  function bitIndex(index) {
    if (!Number.isInteger(index) || index < 0 || index > 31) throw new RangeError('Bit index must be 0 to 31');
    return index;
  }
  game.gameplay.isBitSet = (value, bit) => (bitValue(value) & (1 << bitIndex(bit))) !== 0;
  game.gameplay.setBit = (value, bit) => bitValue(value) | (1 << bitIndex(bit));
  game.gameplay.clearBit = (value, bit) => bitValue(value) & ~(1 << bitIndex(bit));
  game.gameplay.setBitsInRange = (value, start, end, replacement) => {
    if (bitIndex(start) > bitIndex(end)) throw new RangeError('Bit range must be ascending');
    const mask = 2 ** (end - start + 1) - 1;
    if (!Number.isInteger(replacement) || replacement < 0 || replacement > Math.min(mask, 0x7fffffff)) {
      throw new RangeError('Expected a nonnegative int32 that fits the bit range');
    }
    return (bitValue(value) & ~(mask << start)) | (replacement << start);
  };
  game.system = {
    vdist: (x1, y1, z1, x2, y2, z2) =>
      game.gameplay.getDistanceBetweenCoords(x1, y1, z1, x2, y2, z2, true),
    vdist2: (x1, y1, z1, x2, y2, z2) =>
      new Vector3(x1, y1, z1).distanceSqr(new Vector3(x2, y2, z2)),
    // GTA's script trigonometry uses degrees.
    sin: value => Math.sin(value * Math.PI / 180),
    cos: value => Math.cos(value * Math.PI / 180),
    sqrt: Math.sqrt,
    vmag: (x, y, z) => Math.hypot(x, y, z),
    vmag2: (x, y, z) => x * x + y * y + z * z,
    ceil: Math.ceil,
    floor: Math.floor,
    round(value) {
      if (!Number.isFinite(value)) throw new TypeError('Expected a finite number');
      const result = Math.round(Math.fround(value));
      if (result < -0x80000000 || result > 0x7fffffff) throw new RangeError('Rounded value must fit a signed 32-bit integer');
      return result === 0 ? 0 : result;
    },
    shiftLeft: (value, count) => bitValue(value) << bitIndex(count),
    shiftRight: (value, count) => bitValue(value) >> bitIndex(count),
    pow: Math.pow,
    toFloat: Math.fround,
  };
  game.waitAsync = milliseconds => {
    check();
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 0x7fffffff) {
      throw new RangeError('mp.game.waitAsync requires a finite delay from 0 to 2147483647 milliseconds');
    }
    if (typeof schedule !== 'function') throw new Error('mp.game.waitAsync requires the MiNT resource timer');
    return new Promise(resolve => schedule(resolve, milliseconds));
  };
  game.wait = () => {
    throw new Error('mp.game.wait is not supported: MiNT cannot synchronously suspend a JavaScript handler. Refactor the caller to async and await mp.game.waitAsync(milliseconds).');
  };
  game.gxt = {
    get: key => host('getGxtText', key) ?? '',
    set(key, text) {
      if (typeof key !== 'string') {
        return unsupported('numeric GXT override keys', 'use a text label so MiNT can remove the override on reset');
      }
      host('addGxtText', key, text);
      gxtKeys.add(key);
    },
    reset() {
      check();
      for (const key of gxtKeys) {
        host('removeGxtText', key);
        gxtKeys.delete(key);
      }
    },
  };
  const alignment = value => Number.isInteger(value) && value >= 0 && value <= 127
    ? String.fromCharCode(value) : value;
  game.ui.setMinimapComponentValues = (name, alignX, alignY, posX, posY, sizeX, sizeY) => {
    host('setMinimapComponentPosition', name, alignment(alignX), alignment(alignY), posX, posY, sizeX, sizeY);
    minimapComponents.add(name);
  };
  game.ui.resetMinimapComponentValues = names => {
    check();
    const components = Array.isArray(names) ? names : [names];
    if (components.some(name => typeof name !== 'string' || !name || name.includes('\0'))) {
      throw new TypeError('Minimap reset expects component names');
    }
    for (const name of components) {
      host('resetMinimapComponentPosition', name);
      minimapComponents.delete(name);
    }
  };
  const controls = [[], []];
  const hud = [[], []];
  function setBatch(batches, enabled, values) {
    check();
    const ids = Array.isArray(values) ? Array.from(values) : null;
    if (typeof enabled !== 'boolean' || ids === null
      || ids.some(value => !Number.isInteger(value) || value < 0 || value > 0x7fffffff)) {
      throw new TypeError('Batch expects a boolean and an array of nonnegative int32 IDs');
    }
    batches[Number(enabled)] = ids;
  }
  game.controls.setDisableControlActionBatch = (moveOrLook, actions) => setBatch(controls, moveOrLook, actions);
  game.controls.applyDisableControlActionBatch = () => {
    check();
    for (const action of controls[1]) named('disableControlAction', [0, action, true]);
    for (const action of controls[0]) named('disableControlAction', [2, action, true]);
  };
  game.ui.setShowHudComponentsThisFrameBatch = (show, components) => setBatch(hud, show, components);
  game.ui.applyShowHudComponentsThisFrameBatch = () => {
    check();
    for (const component of hud[1]) named('showHudComponentThisFrame', [component]);
    for (const component of hud[0]) named('hideHudComponentThisFrame', [component]);
  };
  game.dispose = () => {
    if (disposed) return;
    let firstError;
    if (!defaultEngineBehaviour) {
      try { game.vehicle.defaultEngineBehaviour = true; }
      catch (error) { firstError = error; }
    }
    for (const [keys, method] of [[gxtKeys, 'removeGxtText'], [minimapComponents, 'resetMinimapComponentPosition']]) {
      for (const key of keys) {
        try { host(method, key); }
        catch (error) { firstError ??= error; }
      }
      keys.clear();
    }
    disposed = true;
    if (firstError) throw firstError;
  };
  game.stats ??= {};
  game.stats.statSetInt = (statName, value, save = true) => named('statSetInt', [statName, value, save]);
  for (const [namespace, aliases] of Object.entries({
    audio: {
      playAmbientSpeechAtCoords: 'playAmbientSpeechFromPositionNative',
      playAmbientSpeechWithVoice: 'playPedAmbientSpeechWithVoiceNative',
    },
    cam: {
      clampGameplayCamPitch: 'setThirdPersonCamRelativePitchLimitsThisUpdate',
      clampGameplayCamYaw: 'setThirdPersonCamRelativeHeadingLimitsThisUpdate',
      setGameplayCamRawPitch: 'setFirstPersonShooterCameraPitch',
      setGameplayCamRawYaw: 'setFirstPersonShooterCameraHeading',
    },
    controls: {
      isInputDisabled: 'isUsingKeyboardAndMouse', setControlNormal: 'setControlValueNextFrame',
      setPadShake: 'setControlShake', stopPadShake: 'stopControlShake',
    },
    dlc1: { getNumForcedComponents: 'getShopPedApparelForcedComponentCount' },
    gameplay: {
      disableAutomaticRespawn: 'pauseDeathArrestRestart',
      setRainFxIntensity: 'setRain', setWeatherTypeTransition: 'setCurrWeatherState',
    },
    graphics: {
      callScaleformMovieFunctionFloatParams: 'callScaleformMovieMethodWithNumber',
      callScaleformMovieFunctionMixedParams: 'callScaleformMovieMethodWithNumberAndString',
      callScaleformMovieFunctionStringParams: 'callScaleformMovieMethodWithString',
      drawLightWithRangeAndShadow: 'drawLightWithRangeex',
      drawMarker: 'drawMarker', drawScaleformMovie3d: 'drawScaleformMovie3d',
      set2dLayer: 'setScriptGfxDrawOrder',
      drawScaleformMovie3dNonAdditive: 'drawScaleformMovie3dSolid',
      drawSpotLightWithShadow: 'drawShadowedSpotLight', getScreenAspectRatio: 'getAspectRatio',
      hasHudScaleformLoaded: 'hasScaleformScriptHudMovieLoaded',
      hasNamedScaleformMovieLoaded: 'hasScaleformMovieFilenameLoaded',
      pushScaleformMovieFunctionFromHudComponent: 'beginScaleformScriptHudMovieMethod',
      pushScaleformMovieFunctionN: 'beginScaleformMovieMethodOnFrontend',
      pushScaleformMovieFunctionParameterString: 'scaleformMovieMethodAddParamPlayerNameString',
      requestHudScaleform: 'requestScaleformScriptHudMovie',
      setBlackout: 'setArtificialLightsState',
      setForcePedFootstepsTracks: 'useSnowFootVfxWhenUnsheltered',
      setForceVehicleTrails: 'useSnowWheelVfxWhenUnsheltered',
      setParticleFxLoopedRange: 'setParticleFxLoopedFarClipDist',
      setPtfxAssetNextCall: 'useParticleFxAsset', transitionFromBlurred: 'triggerScreenblurFadeOut',
      transitionToBlurred: 'triggerScreenblurFadeIn',
    },
    interior: { disableInteriorProp: 'deactivateInteriorEntitySet', enableInteriorProp: 'activateInteriorEntitySet',
      isInteriorPropEnabled: 'isInteriorEntitySetActive' },
    mobile: { moveFinger: 'cellSetInput' },
    object: {
      doesDoorExist: 'isDoorRegisteredWithSystem', doorControl: 'setLockedUnstreamedInDoorOfType',
      isPickupWithinRadius: 'doesPickupOfTypeExistInArea', setDoorAjarAngle: 'doorSystemSetOpenRatio',
    },
    pathfind: { getSupportsGpsRouteFlag: 'getVehicleNodeIsGpsAllowed' },
    ped: {
      getFirstParentIdForPedType: 'getPedHeadBlendFirstIndex',
      getNumHeadOverlayValues: 'getPedHeadOverlayNum',
      getNumParentPedsOfType: 'getPedHeadBlendNumHeads',
      getTattooZone: 'getPedDecorationZoneFromHashes',
    },
    rope: { getRopeLength: 'ropeGetDistanceBetweenEnds' },
    streaming: { setFocusArea: 'setFocusPosAndVel' },
    ui: {
      drawNotification: 'endTextCommandThefeedPostTicker',
      getBlipInfoIdCoord: 'getBlipCoords', getLabelText: 'getFilenameForAudioConversation',
      getTextScaleHeight: 'getRenderedCharacterHeight',
      getTextSubstring: 'getCharacterFromAudioConversationFilename',
      getTextSubstringSafe: 'getCharacterFromAudioConversationFilenameWithByteLimit',
      getTextSubstringSlice: 'getCharacterFromAudioConversationFilenameBytes',
      isMinimapAreaRevealed: 'getMinimapFowCoordinateIsRevealed',
      requestAdditionalText2: 'requestAdditionalTextForDlc',
      setCursorSprite: 'setMouseCursorStyle', setTextEntry: 'beginTextCommandDisplayText',
      setHudColour: 'replaceHudColourWithRgba', setMinimapRevealed: 'setMinimapHideFow',
      setNotificationFlashColor: 'thefeedSetRgbaParameterForNextMessage',
      setNotificationTextEntry: 'beginTextCommandThefeedPost',
      setPlayerBlipPositionThisFrame: 'setFakePausemapPlayerPositionThisFrame',
      setPlayerCashChange: 'changeFakeMpCash', setRadarZoomLevelThisFrame: 'setRadarZoomToDistance',
    },
    vehicle: {
      displayDistantVehicles: 'setDistantCarsEnabled', getVehicleModelMaxSpeed: 'getVehicleModelEstimatedMaxSpeed',
    },
  })) {
    for (const [alias, name] of Object.entries(aliases)) game[namespace][alias] = (...args) => named(name, args);
  }
  game.player.resetStamina = () => named('resetPlayerStamina', [named('playerId', [])]);
  game.player.restoreStamina = value => named('restorePlayerStamina', [named('playerId', []), value]);
  game.vehicle.getVehicleModelMaxNumberOfPassengers = model => named('getVehicleModelNumberOfSeats', [model]) - 1;
  game.entity.setObjectAsNoLongerNeeded = handle => { named('setObjectAsNoLongerNeeded', [[unwrap(handle)]]); };
  game.graphics.setScaleformMovieAsNoLongerNeeded = handle => { named('setScaleformMovieAsNoLongerNeeded', [[handle]]); };
  const drawFullscreen = game.graphics.drawScaleformMovieFullscreen;
  game.graphics.drawScaleformMovieFullscreen = (handle, r, g, b, a, flag) =>
    drawFullscreen(handle, r, g, b, a, typeof flag === 'boolean' ? Number(flag) : flag);
  game.fire.addExplosion = (x, y, z, type, damage, audible, invisible, shake, noDamage = false) =>
    named('addExplosion', [x, y, z, type, damage, audible, invisible, shake, noDamage]);
  game.weapon.createWeaponObject = (hash, ammo, x, y, z, showModel, scale, model, register = false, scriptHost = false) =>
    named('createWeaponObject', [hash, ammo, x, y, z, showModel, scale, model, register, scriptHost]);
  game.player.setHealthRechargeMultiplier = value => named('setPlayerHealthRechargeMultiplier', [named('playerId', []), value]);
  game.player.setMeleeWeaponDefenseModifier = value => named('setPlayerMeleeWeaponDefenseModifier', [named('playerId', []), value]);
  game.player.setWeaponDefenseModifier = value => named('setPlayerWeaponDefenseModifier', [named('playerId', []), value]);
  game.player.setVehicleDefenseModifier = value => named('setPlayerVehicleDefenseModifier', [named('playerId', []), value]);
  game.player.setVehicleDamageModifier = value => named('setPlayerVehicleDamageModifier', [named('playerId', []), value]);
  game.player.isFreeAiming = () => named('isPlayerFreeAiming', [named('playerId', [])]);
  game.player.disableFiring = (playerOrToggle, toggle) => {
    if (typeof playerOrToggle === 'boolean' && toggle === undefined) {
      return named('disablePlayerFiring', [named('playerId', []), playerOrToggle]);
    }
    return named('disablePlayerFiring', [playerOrToggle, toggle]);
  };
  game.player.isFreeAimingAtEntity = entity => named('isPlayerFreeAimingAtEntity', [named('playerId', []), entity]);
  game.player.getInvincible = () => named('getPlayerInvincible', [named('playerId', [])]);
  game.player.setLockon = toggle => named('setPlayerLockon', [named('playerId', []), toggle]);
  game.player.setLockonRangeOverride = range => named('setPlayerLockonRangeOverride', [named('playerId', []), range]);
  game.ped.addRelationshipGroup = name => {
    const group = [0];
    named('addRelationshipGroup', [name, group]);
    return group[0];
  };
  game.pathfind.getStreetNameAtCoord = (x, y, z, streetName = 0, crossingRoad = 0) => {
    const street = [streetName], crossing = [crossingRoad];
    named('getStreetNameAtCoord', [x, y, z, street, crossing]);
    return { streetName: street[0], crossingRoad: crossing[0] };
  };
  // Named RAGE wrappers return output fields directly. Both the short form
  // and older declarations with explicit out arguments are in use. Only
  // opt in methods whose return shape is known, never infer it for invoke().
  function outputFields(name, fields) {
    const hash = byName.get(name);
    const parameters = nativeMap[hash][2];
    const outputs = parameters.filter(kind => kind.endsWith('*'));
    const inputs = parameters.length - outputs.length;
    if (outputs.length !== (fields?.length ?? 1)) throw new Error('Unexpected output count for ' + name);
    return (...args) => {
      const full = args.length === parameters.length;
      if (!full && args.length !== inputs) {
        throw new TypeError(`mp.game native ${name} expects ${inputs} or ${parameters.length} arguments`);
      }
      let input = 0;
      const slots = [];
      const values = parameters.map((kind, index) => {
        if (!kind.endsWith('*')) return args[full ? index : input++];
        const initial = full ? args[index] ?? 0 : 0;
        const slot = [kind === 'Vector3*' ? new Vector3(initial).toArray() : initial];
        slots.push(slot);
        return slot;
      });
      call(hash, values);
      const read = index => outputs[index] === 'Vector3*' ? new Vector3(slots[index][0]) : slots[index][0];
      if (!fields) return read(0);
      return Object.fromEntries(fields.map((field, index) => [field, read(index)]));
    };
  }
  for (const name of ['getSafeCoordForPed', 'getVehicleNodePosition', 'getClosestMajorVehicleNode',
    'getClosestVehicleNode', 'getNthClosestVehicleNode']) {
    game.pathfind[name] = outputFields(name);
  }
  game.pathfind.getClosestVehicleNodeWithHeading = outputFields('getClosestVehicleNodeWithHeading',
    ['outPosition', 'outHeading']);
  game.pathfind.getNthClosestVehicleNodeFavourDirection = outputFields('getNthClosestVehicleNodeFavourDirection',
    ['outPosition', 'outHeading']);
  game.pathfind.getNthClosestVehicleNodeWithHeading = outputFields('getNthClosestVehicleNodeWithHeading',
    ['outPosition', 'heading', 'unknown1']);
  game.pathfind.getVehicleNodeProperties = outputFields('getVehicleNodeProperties', ['density', 'flags']);
  game.fire.getClosestFirePos = outputFields('getClosestFirePos');
  game.gameplay.findSpawnPointInDirection = outputFields('findSpawnPointInDirection');
  game.mobile.getMobilePhonePosition = outputFields('getMobilePhonePosition');
  game.mobile.getMobilePhoneRotation = outputFields('getMobilePhoneRotation');
  game.mobile.getMobilePhoneRenderId = outputFields('getMobilePhoneRenderId');
  const clockFields = ['year', 'month', 'day', 'hour', 'minute', 'second'];
  game.time.getLocalTime = outputFields('getLocalTime', clockFields);
  game.time.getLocalTimeGmt = outputFields('getUtcTime', clockFields);
  game.time.getPosixTime = outputFields('getPosixTime', clockFields);
  const hudColour = outputFields('getHudColour', ['r', 'g', 'b', 'a']);
  game.ui.getHudColour = (hudIndex, ...args) => ({ hudIndex, ...hudColour(hudIndex, ...args) });
  game.water.getWaterHeight = outputFields('getWaterHeight');
  game.water.getWaterHeightNoWaves = outputFields('getWaterHeightNoWaves');
  game.object.deleteObject = handle => { named('deleteObject', [[handle]]); };
  game.ui.removeBlip = handle => { named('removeBlip', [[handle]]); };
  game.object.getObjectOffsetFromCoords = (...args) => named('getOffsetFromCoordAndHeadingInWorldCoords', args);
  game.gameplay.getGroundZFor3dCoord = (x, y, z, groundOrFlag = false, flag = false) => {
    // Older RAGE typings expose the initial float output slot before the first flag.
    const legacy = typeof groundOrFlag === 'number';
    if (legacy && !Number.isFinite(groundOrFlag)) throw new TypeError('groundZ must be finite');
    const ground = [legacy ? groundOrFlag : 0];
    // RAGE returns the elevation, or zero when the native cannot find a surface.
    return named('getGroundZFor3dCoord', [x, y, z, ground, legacy ? flag : groundOrFlag, legacy ? false : flag])
      ? ground[0] : 0;
  };

  // RAGE's older signatures omit flags present in MiNT's current GTA catalog.
  game.cam.renderScriptCams = (render, ease, easeTime, p3, p4) =>
    named('renderScriptCams', [render, ease, easeTime, p3, p4, 0]);
  game.cam.getNearDof = camera => named('getCamNearDof', [camera]);
  game.graphics.drawRect = (x, y, width, height, r, g, b, a) =>
    named('drawRect', [x, y, width, height, r, g, b, a, false]);
  game.graphics.drawSprite = (dictionary, texture, x, y, width, height, heading, r, g, b, a, p11 = false) =>
    named('drawSprite', [dictionary, texture, x, y, width, height, heading, r, g, b, a, p11, false]);
  game.ui.drawText = (x, y) => named('endTextCommandDisplayText', [x, y, 0]);

  // MiNT output tuples include the native result in slot zero, even for void natives.
  const output = (name, ...args) => invoker.invoke(byName.get(name), ...args);
  function shapeResult(handle, material) {
    check();
    const tuple = output(material ? 'getShapeTestResultIncludingMaterial' : 'getShapeTestResult', handle);
    const [status, hit, end, normal] = tuple;
    const entity = tuple[material ? 5 : 4];
    const result = {
      status,
      hit: status === 2 && hit,
      endCoords: new Vector3(end),
      surfaceNormal: new Vector3(normal),
      entityHit: status === 2 && hit && entity ? entityFromHandle(entity) ?? entity : 0,
    };
    if (material) result.materialHash = tuple[4];
    return result;
  }
  game.worldprobe = {
    castRayPointToPoint: game.shapetest.startExpensiveSynchronousShapeTestLosProbe,
    startShapeTestBox: game.shapetest.startShapeTestBox,
    startShapeTestCapsule: game.shapetest.startShapeTestCapsule,
    startShapeTestLosProbe: game.shapetest.startShapeTestLosProbe,
    getShapeTestResult: handle => shapeResult(handle, false),
    getShapeTestResultEx: handle => shapeResult(handle, true),
  };
  game.gameplay.getModelDimensions = model => {
    const [, min, max] = output('getModelDimensions', model);
    return { min: new Vector3(min), max: new Vector3(max) };
  };
  for (const [alias, name] of Object.entries({ getEntityIsFreeAimingAt: 'getEntityPlayerIsFreeAimingAt', getTargetEntity: 'getPlayerTargetEntity' })) {
    game.player[alias] = () => {
      const [result, handle] = output(name, named('playerId', []));
      return result && handle ? entityFromHandle(handle) : undefined;
    };
  }
  game.weapon.getLastPedWeaponImpactCoord = ped => {
    const [result, coords] = output('getPedLastWeaponImpactCoord', unwrap(ped));
    return { result, coords: new Vector3(coords) };
  };
  const resolution = name => {
    const [, x, y] = output(name);
    return { x, y };
  };
  game.graphics.getScreenResolution = () => resolution('getScreenResolution');
  game.graphics.getScreenActiveResolution = () => resolution('getActualScreenResolution');
  game.graphics.getActiveScreenResolution = game.graphics.getScreenActiveResolution;
  game.graphics.getScreenCoordFromWorldCoord = (x, y, z) => {
    const [result, screenX, screenY] = output('getScreenCoordFromWorldCoord', x, y, z);
    return { result, screenX, screenY };
  };
  game.graphics.world3dToScreen2d = position => {
    const { x, y, z } = new Vector3(position);
    const projected = game.graphics.getScreenCoordFromWorldCoord(x, y, z);
    return projected.result ? { x: projected.screenX, y: projected.screenY } : undefined;
  };
  game.graphics.screen2dToWorld3d = point => {
    const x = point?.x ?? point?.[0];
    const y = point?.y ?? point?.[1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('Screen position requires two finite coordinates');
    const size = host('getScreenResolution');
    if (!Number.isFinite(size?.x) || !Number.isFinite(size?.y) || size.x <= 0 || size.y <= 0) {
      throw new Error('Screen resolution is unavailable');
    }
    const origin = new Vector3(host('getCamPos'));
    const far = new Vector3(host('screenToWorld', x * size.x, y * size.y));
    const delta = far.subtract(origin);
    const length = delta.length();
    if (!Number.isFinite(length) || length === 0) throw new Error('Screen position did not produce a ray direction');
    return origin.add(delta.multiply(10 / length));
  };
  game.graphics.drawText = (text, position, options = {}) => {
    if (typeof text !== 'string') throw new TypeError('drawText text must be a string');
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('drawText options must be an object');
    for (const key of Object.keys(options)) {
      if (!['font', 'scale', 'color', 'outline', 'centre'].includes(key)) {
        throw new Error(`drawText option ${key} is not supported by this bridge`);
      }
    }
    if (options.scale !== undefined && !Number.isFinite(options.scale)
      && (!Array.isArray(options.scale) || options.scale.length !== 2)) {
      throw new TypeError('drawText scale must be a finite number or [x, y]');
    }
    if (options.color !== undefined && (!Array.isArray(options.color) || options.color.length !== 4)) {
      throw new TypeError('drawText color must be [r, g, b, a]');
    }
    const x = position?.x ?? position?.[0];
    const y = position?.y ?? position?.[1];
    const z = position?.z ?? position?.[2];
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('drawText requires finite coordinates');
    const screen = z === undefined ? { x, y } : game.graphics.world3dToScreen2d({ x, y, z });
    if (!screen) return;
    const scale = Number.isFinite(options.scale) ? [options.scale, options.scale] : options.scale ?? [0, 0.35];
    const color = options.color ?? [255, 255, 255, 255];
    game.ui.setTextFont(options.font ?? 0);
    game.ui.setTextScale(scale[0] ?? 0, scale[1] ?? 0.35);
    game.ui.setTextColour(color[0] ?? 255, color[1] ?? 255, color[2] ?? 255, color[3] ?? 255);
    game.ui.setTextCentre(options.centre ?? false);
    if (options.outline) game.ui.setTextOutline();
    game.ui.beginTextCommandDisplayText('STRING');
    game.ui.addTextComponentSubstringPlayerName(text);
    game.ui.drawText(screen.x, screen.y);
  };
  game.graphics.notify = text => {
    game.ui.beginTextCommandThefeedPost('STRING');
    game.ui.addTextComponentSubstringPlayerName(text);
    named('endTextCommandThefeedPostTicker', [false, true]);
  };
  installGameAudio(game, { named, check, warn });
  installGameHud(game, { named, check, warn });
  installGamePhysics(game, { named, check, warn, unwrap, entityFromHandle });
  installGameWorld(game, { named, check, warn, unwrap, missionTrains });
  return game;
}
