/*
 * RAGE camera API signatures were checked against ragemp-fivem-bridge at
 * 4f500e3230bf540b5c75fa31db12ccd6deb55507 (packages/client/src/Entities/CameraMp.ts).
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
import { Vector3, unsupported } from './shared.js';

const direction = rotation => {
  const pitch = rotation.x * Math.PI / 180;
  const yaw = rotation.z * Math.PI / 180;
  const horizontal = Math.abs(Math.cos(pitch));
  return new Vector3(-Math.sin(yaw) * horizontal, Math.cos(yaw) * horizontal, Math.sin(pitch));
};

export function createCameras(game) {
  const owned = new Map();
  const states = new WeakMap();
  let nextId = 0;
  let disposed = false;
  const assertOpen = () => { if (disposed) throw new Error('Camera pool is disposed'); };
  const stateOf = camera => {
    assertOpen();
    const state = states.get(camera);
    if (!state || !owned.has(state.id) || !game.cam.doesExist(state.handle)) {
      throw new Error('Camera has been destroyed');
    }
    return state;
  };

  class Camera {
    constructor(id, handle) { states.set(this, { id, handle }); }
    get id() { return states.get(this).id; }
    get type() { return 'camera'; }
    get handle() { return stateOf(this).handle; }
    get valid() { return !disposed && owned.has(this.id) && game.cam.doesExist(states.get(this).handle); }
    get position() { return this.getCoord(); }
    set position(value) { const v = new Vector3(value); this.setCoord(v.x, v.y, v.z); }
    get rotation() { return this.getRot(2); }
    set rotation(value) { const v = new Vector3(value); this.setRot(v.x, v.y, v.z, 2); }
    getDirection() { return direction(this.rotation); }
    doesExist() { return this.valid; }
    destroy(scriptHostCamera = false) {
      if (!owned.has(this.id)) return;
      const { handle } = states.get(this);
      if (game.cam.doesExist(handle)) game.cam.destroy(handle, scriptHostCamera);
      owned.delete(this.id);
    }
    setActiveWithInterp(from, duration, easeLocation = 1, easeRotation = 1) {
      game.cam.setActiveWithInterp(this.handle, from?.handle ?? from, duration, easeLocation, easeRotation);
    }
    attachTo(entity, x, y, z, relative = true) {
      game.cam.attachToEntity(this.handle, entity, x, y, z, relative);
    }
    pointAt(entity, x = 0, y = 0, z = 0, relative = true) {
      game.cam.pointAtEntity(this.handle, entity, x, y, z, relative);
    }
    getDofParam() {
      return unsupported('Camera.getDofParam', 'hash-based DOF queries are unavailable; use Camera.getNearDof/getFarDof where applicable and track other DOF settings in your script');
    }
    setDofParam() {
      return unsupported('Camera.setDofParam', 'hash-based DOF parameters are unavailable; migrate to Camera.setNearDof/setFarDof/setDofStrength/setDofPlanes or other named DOF methods');
    }
  }

  const methods = [
    'getCoord', 'setCoord', 'getRot', 'setRot', 'isActive', 'setActive', 'isInterpolating', 'isRendering',
    'getFov', 'setFov', 'getNearClip', 'setNearClip', 'getFarClip', 'setFarClip', 'getNearDof', 'setNearDof',
    'getFarDof', 'setFarDof', 'setDofStrength', 'setDofPlanes', 'setUseShallowDofMode', 'setDofFnumberOfLens',
    'setDofFocusDistanceBias', 'setDofFocalLengthMultiplier', 'setDofMaxNearInFocusDistance',
    'setDofMaxNearInFocusDistanceBlendLevel', 'setMotionBlurStrength', 'setAffectsAiming', 'setInheritRollVehicle',
    'setDebugName', 'attachToPedBone', 'detach', 'pointAtCoord', 'pointAtPedBone', 'stopPointing',
    'shake', 'isShaking', 'setShakeAmplitude', 'stopShaking', 'animatedShake', 'playAnim', 'isPlayingAnim',
    'getAnimCurrentPhase', 'setAnimCurrentPhase', 'getSplinePhase', 'setParams',
  ];
  for (const method of methods) {
    Camera.prototype[method] = function (...args) { return game.cam[method](this.handle, ...args); };
  }
  Camera.prototype.setDofMaxNearInFocuxDistanceBlendLevel = Camera.prototype.setDofMaxNearInFocusDistanceBlendLevel;

  const gameplay = {
    id: -1,
    type: 'camera',
    get valid() { return !disposed; },
    get handle() { return unsupported('Gameplay camera has no stable script camera handle'); },
    get position() { return this.getCoord(); },
    get rotation() { return this.getRot(2); },
    getCoord() { assertOpen(); return game.cam.getGameplayCoord(); },
    getRot(order = 2) { assertOpen(); return game.cam.getGameplayRot(order); },
    getFov() { assertOpen(); return game.cam.getGameplayFov(); },
    getDirection() { return direction(this.rotation); },
    doesExist() { return !disposed; },
    setActive(active) {
      assertOpen();
      if (active !== true && active !== 1) return unsupported('Disabling the gameplay camera directly');
      game.cam.renderScriptCams(false, false, 0, true, false);
    },
    destroy() { return unsupported('Destroying the gameplay camera'); },
  };
  const gameplayMethods = {
    isActive: 'isGameplayRendering', isRendering: 'isGameplayRendering',
    getRelativeHeading: 'getGameplayRelativeHeading', setRelativeHeading: 'setGameplayRelativeHeading',
    getRelativePitch: 'getGameplayRelativePitch', setRelativePitch: 'setGameplayRelativePitch',
    shake: 'shakeGameplay', isShaking: 'isGameplayShaking',
    setShakeAmplitude: 'setGameplayShakeAmplitude', stopShaking: 'stopGameplayShaking',
  };
  for (const [method, native] of Object.entries(gameplayMethods)) {
    gameplay[method] = (...args) => { assertOpen(); return game.cam[native](...args); };
  }

  const pool = {
    gameplay,
    new(name, position = new Vector3(), rotation = new Vector3(), fov = 50) {
      assertOpen();
      if (typeof name !== 'string' || !name) throw new TypeError('Camera name must be a nonempty string');
      if (name === 'gameplay') return gameplay;
      const p = new Vector3(position);
      const r = new Vector3(rotation);
      const handle = game.cam.createCamWithParams('DEFAULT_SCRIPTED_CAMERA',
        p.x, p.y, p.z, r.x, r.y, r.z, fov, false, 2);
      if (!Number.isInteger(handle) || handle === 0 || !game.cam.doesExist(handle)) {
        throw new Error(`Failed to create camera ${name}`);
      }
      const camera = new Camera(nextId++, handle);
      owned.set(camera.id, camera);
      return camera;
    },
    get length() { return pool.toArray().length; },
    get size() { return pool.length; },
    at(id) { const camera = owned.get(id); return camera?.valid ? camera : undefined; },
    atHandle(handle) { return pool.toArray().find(camera => states.get(camera).handle === handle); },
    exists(camera) { return states.has(camera) && camera.valid; },
    toArray() { return [...owned.values()].filter(camera => camera.valid); },
    toArrayFast() { return pool.toArray(); },
    forEach(callback) { pool.toArray().forEach(callback); },
    forEachFast(callback) { pool.forEach(callback); },
    apply(callback, ...args) { for (const camera of pool.toArray()) callback(camera, ...args); },
    [Symbol.iterator]() { return pool.toArray()[Symbol.iterator](); },
    dispose() {
      if (disposed) return;
      const errors = [];
      if (owned.size) {
        try {
          const rendering = game.cam.getRendering();
          if ([...owned.values()].some(camera => states.get(camera).handle === rendering)) {
            game.cam.renderScriptCams(false, false, 0, true, false);
          }
        } catch (error) { errors.push(error); }
      }
      for (const camera of [...owned.values()]) {
        try { camera.destroy(); } catch (error) { errors.push(error); }
      }
      owned.clear();
      disposed = true;
      if (errors.length) throw errors[0];
    },
  };
  return pool;
}
