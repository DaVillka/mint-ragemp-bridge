import { nativeMap } from './native-map.generated.js';

// Only the RAGE facade and its static inspector accept these old call shapes.
// The standalone MiNT invoker continues to require the exact catalog signature.
const rageDefaults = new Map([
  ['setEntityInvincible', [2, false]],
  ['attachEntityToEntity', [15, false]],
  ['drawSpriteNamedRendertarget', [11, false]],
  ['playPedAmbientSpeechNative', [3, true]],
  ['setPedAmmo', [3, false]],
]);

export function rageTrailingFlag(name, parameters, count) {
  const entry = rageDefaults.get(name);
  if (entry && entry[0] === count && parameters.length === count + 1 && parameters[count] === 'Bool') return entry[1];
}

export function isTextEntryAlias(hash) {
  return typeof hash === 'string' && hash.length === 10 && /^0x32ca01c3$/i.test(hash);
}

export function normalizeNativeHash(hash) {
  if (typeof hash === 'bigint' && hash >= 0n && hash <= 0xffffffffffffffffn) {
    return '0x' + hash.toString(16).toUpperCase().padStart(16, '0');
  }
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{16}$/i.test(hash)) {
    throw new TypeError('Native hash must be a 0x-prefixed 16-digit hexadecimal string or uint64 bigint; numbers lose precision.');
  }
  return '0x' + hash.slice(2).toUpperCase();
}

// MiNT performs ABI marshalling and strict value validation. Results, including
// [nativeResult, ...pointerOutputs] tuples and native Vector3 objects, pass through unchanged.
export function createInvoker(natives, unwrap = value => value) {
  if (!natives || typeof natives !== 'object' || typeof unwrap !== 'function') {
    throw new TypeError('createInvoker requires the MiNT natives module and an entity unwrap function.');
  }
  return {
    invoke(hash, ...args) {
      const normalized = normalizeNativeHash(hash);
      const descriptor = nativeMap[normalized];
      if (!descriptor) throw new Error(`Native ${normalized} is outside the MiNT native allowlist.`);
      const [name, , parameters] = descriptor;
      let required = parameters.length;
      while (required > 0 && parameters[required - 1].endsWith('*')) required--;
      if (args.length < required || args.length > parameters.length) {
        const count = required === parameters.length ? `${required}` : `${required}..${parameters.length}`;
        throw new TypeError(`Native ${name} expects ${count} arguments, received ${args.length}.`);
      }
      const values = args.map((value, index) =>
        parameters[index] === 'Handle' || parameters[index] === 'Handle*' ? unwrap(value) : value);
      if (typeof natives.invoke === 'function') return natives.invoke(normalized, ...values);
      if (typeof natives[name] !== 'function') {
        throw new Error(`Native ${name} is unavailable in this MiNT runtime.`);
      }
      return natives[name](...values);
    },
  };
}
