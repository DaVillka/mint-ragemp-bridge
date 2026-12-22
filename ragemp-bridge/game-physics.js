import { localPickupMigration } from './shared.js';

// Older declarations include scalar placeholders even when GTA writes a vector.
// Keep actual RAGE output references writable through the normal native bridge.
const output = (value, initial = 0) => Array.isArray(value) ? value : [initial];

function ropeName(value) {
  if (value === 0 || value == null) return null;
  if (typeof value !== 'string') throw new TypeError('Expected a rope material or bone name, or null');
  return value;
}

function ropeComponent(value) {
  // Old RAGE declarations use booleans for the first two component indices.
  if (typeof value === 'boolean') return Number(value);
  if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) throw new RangeError('Invalid rope component');
  return value;
}

function animationName(value) {
  if (typeof value !== 'string' || !value.length) throw new TypeError('Expected an animation name');
  return value;
}

export function installGamePhysics(game, { named, check, warn, unwrap, entityFromHandle }) {
  const { rope, water, entity, object, pathfind } = game;

  // The legacy rope API returns the numeric script handle. GTA's final argument
  // is a nullable material name, commonly supplied as a null pointer (0).
  rope.addRope = (x, y, z, rx, ry, rz, length, type, initialLength, minLength, changeRate,
    ppuOnly, collision, lockFront, timeMultiplier, breakable, material = null) => {
    check();
    // GTA indexes the stock ropedata.xml table directly.
    if (!Number.isInteger(type) || type < 0 || type > 7) throw new RangeError('Rope type must be 0 through 7');
    return named('addRope', [x, y, z, rx, ry, rz, length, type, initialLength, minLength, changeRate,
      ppuOnly, collision, lockFront, timeMultiplier, breakable, ropeName(material)]);
  };
  rope.attachEntitiesToRope = (handle, first, second, x1, y1, z1, x2, y2, z2, length,
    partA, partB, boneA, boneB) => {
    check();
    named('attachEntitiesToRope', [handle, first, second, x1, y1, z1, x2, y2, z2, length,
      ropeComponent(partA), ropeComponent(partB), ropeName(boneA), ropeName(boneB)]);
  };
  rope.loadRopeData = (handle, preset) => {
    check();
    if (typeof preset !== 'string' || !preset.length) throw new TypeError('Expected a rope preset name');
    named('loadRopeData', [handle, preset]);
  };
  rope.doesRopeExist = handle => named('doesRopeExist', [[handle]]);
  rope.deleteRope = handle => { named('deleteRope', [[handle]]); };
  rope.ropeDrawShadowEnabled = (handle, enabled) => {
    const id = [handle];
    named('ropeDrawShadowEnabled', [id, enabled]);
    return id[0];
  };

  water.testProbeAgainstWater = (x1, y1, z1, x2, y2, z2, point) =>
    named('testProbeAgainstWater', [x1, y1, z1, x2, y2, z2, output(point, [0, 0, 0])]);
  // SCRIPT_WATER_TEST_RESULT_BLOCKED (2) is a hit on land or another solid.
  water.testProbeAgainstAllWater = (x1, y1, z1, x2, y2, z2, flags, point) =>
    named('testProbeAgainstAllWater', [x1, y1, z1, x2, y2, z2, flags, output(point, [0, 0, 0])]) === 1;
  water.testVerticalProbeAgainstAllWater = (x, y, z, flags, height) =>
    named('testVerticalProbeAgainstAllWater', [x, y, z, flags, output(height)]) === 1;

  entity.findAnimEventPhase = (dictionary, animation, event, start, end) =>
    named('findAnimEventPhase', [animationName(dictionary), animationName(animation), animationName(event),
      output(start), output(end)]);
  entity.playSynchronizedMapEntityAnim = (x, y, z, radius, model, scene, animation, dictionary,
    blendIn, blendOut = -8, flags = 0, moverBlendIn = 1000) =>
    named('playSynchronizedMapEntityAnim', [x, y, z, radius, model, scene,
      animationName(animation), animationName(dictionary), blendIn, blendOut, flags, moverBlendIn]);
  entity.stopSynchronizedMapEntityAnim = (x, y, z, radius, model, blendOut) =>
    named('stopSynchronizedMapEntityAnim', [x, y, z, radius, model, blendOut]);

  object.hasClosestObjectOfTypeBeenBroken = (x, y, z, radius, model, searchFlags = 3) => {
    check();
    // SEARCH_LOCATION_EXTERIORS (1), SEARCH_LOCATION_INTERIORS (2), or both.
    if (![1, 2, 3].includes(searchFlags)) throw new RangeError('Object search flags must be 1, 2 or 3');
    return named('hasClosestObjectOfTypeBeenBroken', [x, y, z, radius, model, searchFlags]);
  };
  object.getStateOfClosestDoorOfType = (model, x, y, z, locked, heading) => {
    const state = output(locked, false), ratio = output(heading);
    named('getStateOfClosestDoorOfType', [model, x, y, z, state, ratio]);
    // Legacy RAGE calls the open ratio "heading" and uses 0/1 for the lock.
    return { locked: Number(state[0]), heading: ratio[0] };
  };
  object.removeDoorFromSystem = hash => named('removeDoorFromSystem', [hash, false]);
  object.highlightPlacementCoords = (x, y, z, color) => named('renderFakePickupGlow', [x, y, z, color]);
  object.createPortablePickup2 = () => {
    check();
    warn('mp.game.object.createPortablePickup2', localPickupMigration);
  };

  pathfind.getClosestRoad = (x, y, z, minLength, minLanes, ...args) => {
    if (args.length > 1 && args.length !== 6) {
      throw new TypeError('getClosestRoad expects 5, 6 or 11 arguments');
    }
    const [south, north, lanesSouth, lanesNorth, width] = args.length === 6 ? args : [];
    const ignoreDisabled = args.length ? args[args.length - 1] : true;
    return named('getClosestRoad', [x, y, z, minLength, minLanes, output(south, [0, 0, 0]),
      output(north, [0, 0, 0]), output(lanesSouth), output(lanesNorth), output(width), ignoreDisabled]);
  };
  // Preserve active pedestrian paths and keep road changes on this client.
  pathfind.setPedPathsInArea = (x1, y1, z1, x2, y2, z2, active) =>
    named('setPedPathsInArea', [x1, y1, z1, x2, y2, z2, active, false]);
  pathfind.setPedPathsBackToOriginal = (x1, y1, z1, x2, y2, z2) =>
    named('setPedPathsBackToOriginal', [x1, y1, z1, x2, y2, z2, false]);
  pathfind.setRoadsBackToOriginal = (x1, y1, z1, x2, y2, z2) =>
    named('setRoadsBackToOriginal', [x1, y1, z1, x2, y2, z2, false]);
  pathfind.setRoadsBackToOriginalInAngledArea = (x1, y1, z1, x2, y2, z2, width) =>
    named('setRoadsBackToOriginalInAngledArea', [x1, y1, z1, x2, y2, z2, width, false]);
}
