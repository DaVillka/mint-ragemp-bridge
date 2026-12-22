// Old RAGE declarations use numeric placeholders even for GTA output pointers.
const output = value => Array.isArray(value) ? value : [0];

export const localEffects = Object.freeze(['startParticleFxLoopedOnEntity', 'startParticleFxLoopedOnEntityBone',
  'startParticleFxNonLoopedAtCoord', 'startParticleFxNonLoopedOnPedBone', 'startParticleFxNonLoopedOnEntity']);
export const effectMigration = 'Local effect only. Send the effect to other players from the server.';
export const vehicleMigration = 'Network vehicle skipped. Use mp.vehicles.new on the server.';
export const scenarioMigration = 'Local area only. Create the same area on each client.';
export const lightMigration = 'Per-group lighting is unavailable. Use setArtificialLightsState only if a global blackout is intended.';
export const trainMigration = 'Declare the GTA train configuration name and all carriage models in missionTrains, then load them before spawning.';
export const trafficMigration = 'Only local ambient traffic is cleared. Remove replicated vehicles on the server.';
export const damageMigrations = Object.freeze({
  cancelCurrentDamageEvent: 'Cancellation skipped. Validate and cancel the hit in server weaponDamage.',
  setCurrentDamageEventAmount: 'Damage override skipped. Adjust the hit in server weaponDamage.',
  setEnableLocalOutgoingDamage: 'Local damage switch ignored. Subscribe to outgoingDamage and validate hits on the server.',
});

export function installGameWorld(game, { named, check, warn, unwrap, missionTrains }) {
  const { graphics, vehicle, ped, decisionevent, gameplay } = game;

  for (const name of ['resetLightsState', 'setLightsState']) {
    graphics[name] = () => {
      check();
      warn('mp.game.graphics.' + name, lightMigration);
    };
  }
  gameplay.clearAreaOfVehicles = (x, y, z, radius, leave = false, frustum = false, wrecked = false,
    abandoned = false, broadcast = false, onFire = false, keepTrains = true) => {
    check();
    if (broadcast === true || broadcast === 1) warn('mp.game.gameplay.clearAreaOfVehicles', trafficMigration);
    else if (broadcast !== false && broadcast !== 0) throw new TypeError('Expected a boolean broadcast flag');
    return named('clearAreaOfVehicles', [x, y, z, radius, leave, frustum, wrecked, abandoned, false, onFire, keepTrains]);
  };
  for (const [name, message] of Object.entries(damageMigrations)) {
    game.weapon[name] = () => {
      check();
      warn('mp.game.weapon.' + name, message);
    };
  }
  graphics.startParticleFxNonLoopedAtCoord = (...args) => {
    // Several older packages append the network variant's disabled scope flag.
    if (args.length === 12 && (args[11] === false || args[11] === 0)) args.pop();
    return named('startParticleFxNonLoopedAtCoord', args);
  };

  graphics.requestScaleformMovie3 = name => named('requestScaleformMovieSkipRenderWhilePaused', [name]);
  graphics.setScreenDrawPosition = (x, y) => named('setScriptGfxAlign', [x, y]);
  graphics.setFrozenRenderingDisabled = enabled => named('togglePausedRenderphases', [enabled]);
  // Original hash aliases. One queries playback, the other reads a Scaleform result.
  graphics.loadTvChannel = hash => named('isTvshowCurrentlyPlaying', [hash]);
  graphics.sittingTv = result => named('getScaleformMovieMethodReturnValueString', [result]);

  // GTA Online's particle transport does not distribute effects to MiNT clients.
  for (const command of localEffects) {
    const alias = command + '2';
    graphics[alias] = (...args) => {
      check();
      if (command === 'startParticleFxNonLoopedOnEntity' && args.length === 13) {
        // Old declarations insert an extra boneIndex before scale. GTA has no such slot.
        if (args[8] !== -1 && args[8] !== 0) {
          throw new RangeError('Use startParticleFxNonLoopedOnPedBone2 for a specific ped bone');
        }
        args.splice(8, 1);
      }
      warn('mp.game.graphics.' + alias, effectMigration);
      return named(command, args);
    };
  }

  vehicle.createVehicle = (model, x, y, z, heading = 0, network = false, host = false) => {
    check();
    if (network === true || network === 1) {
      warn('mp.game.vehicle.createVehicle', vehicleMigration);
      return 0;
    }
    return named('createVehicle', [model, x, y, z, heading, network, host, false]);
  };
  vehicle.doesVehicleExistWithDecorator = label => named('doesVehicleExistWithDecorator', [label]) !== 0;
  // Indices vary with the DLC load order. Creating an absent or unloaded consist can crash GTA.
  vehicle.createMissionTrain = (variation, x, y, z, direction, network = false, host = false) => {
    check();
    const id = 'mp.game.vehicle.createMissionTrain';
    if (network || host) {
      warn(id, 'Network trains are unavailable. Only local mission trains are supported.');
      return 0;
    }
    const config = Number.isInteger(variation) && variation >= 0 && variation <= 255 && missionTrains?.[variation];
    let index;
    if (config) {
      try {
        index = named('getMissionTrainConfigIndexByName', [config.name]);
      } catch (error) {
        // Some GTA builds throw on lookup of a missing configuration instead of returning -1.
        warn(id, `Could not resolve train configuration "${config.name}": ${error.message}. ${trainMigration}`);
        return 0;
      }
    }
    if (!config || index !== variation
      || !config.models.every(model => named('hasModelLoaded', [game.joaat(model)]))) {
      warn(id, trainMigration);
      return 0;
    }
    return named('createMissionTrain', [variation, x, y, z, direction, false, false]);
  };
  vehicle.setCargobobHookPosition = (heli, min, max, instant) =>
    named('setPickupRopeLengthForCargobob', [heli, min, max, instant]);
  function releaseTrain(command, train, ...args) {
    const ref = Array.isArray(train) ? train : [unwrap(train)];
    named(command, [ref, ...args]);
    return ref[0];
  }
  vehicle.deleteMissionTrain = train => releaseTrain('deleteMissionTrain', train);
  vehicle.setMissionTrainAsNoLongerNeeded = (train, flags = false) =>
    releaseTrain('setMissionTrainAsNoLongerNeeded', train, flags);

  ped.getPeadheadshotTxdString = id => named('getPedheadshotTxdString', [id]);
  for (const part of ['Hair', 'Blush', 'Lipstick']) {
    ped['isAValid' + part + 'Color'] = id => named('isPed' + part + 'TintForBarber', [id]);
  }
  ped.getClosestPed = (...args) => {
    if (args.length === 9) args.splice(6, 0, 0);
    const handle = output(args[6]);
    args[6] = handle;
    return named('getClosestPed', args) ? handle[0] : 0;
  };
  ped.getGroupSize = (group, leader, followers) => {
    const count = output(followers);
    named('getGroupSize', [group, output(leader), count]);
    return count[0];
  };
  ped.addScenarioBlockingArea = (x1, y1, z1, x2, y2, z2, network = false, cancel = true,
    blockPeds = true, blockVehicles = true) => {
    check();
    if (network === true || network === 1) {
      warn('mp.game.ped.addScenarioBlockingArea', scenarioMigration);
      network = false;
    }
    return named('addScenarioBlockingArea', [x1, y1, z1, x2, y2, z2, network, cancel, blockPeds, blockVehicles]);
  };
  for (const name of ['addShockingEventAtPosition', 'addShockingEventForEntity', 'removeShockingEvent']) {
    decisionevent[name] = (...args) => named(name, args);
  }
  decisionevent.suppressShockingEvent = type => named('suppressShockingEventTypeNextFrame', [type]);

  gameplay.getWeatherTypeTransition = (from, to, progress) => {
    const blend = output(progress);
    named('getCurrWeatherState', [output(from), output(to), blend]);
    return blend[0];
  };
  gameplay.stringToInt = (text, integer) => {
    const value = output(integer);
    return named('stringToInt', [text, value]) ? value[0] : 0;
  };
  function incident(command, args, index) {
    const id = output(index);
    return named(command, [...args, id, 0, 0]) ? id[0] : 0;
  }
  gameplay.createIncident = (type, x, y, z, units, time, id) =>
    incident('createIncident', [type, x, y, z, units, time], id);
  gameplay.createIncidentWithEntity = (type, entity, units, time, id) =>
    incident('createIncidentWithEntity', [type, entity, units, time], id);
}
