import { unsupported } from './shared.js';

const referenceKey = '__mintRageDummy';
const globalDimension = 0xffffffff;
const keyBytes = value => {
    let bytes = 0;
    for (const character of value) {
        const code = character.codePointAt(0);
        bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    }
    return bytes;
};
const integer = (value, name) => {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
        throw new RangeError(`${name} must be an unsigned 32-bit integer`);
    }
    return value;
};
const dimension = value => {
    if (value === -1) return globalDimension;
    if (value !== globalDimension && (!Number.isInteger(value) || value < 0 || value > 0x7fffffff)) {
        throw new RangeError('MiNT supports RAGE dimensions 0..2147483647 and global -1 or 4294967295');
    }
    return value;
};
const keyName = key => {
    if (typeof key !== 'string' || !key || key.includes('\0')) throw new TypeError('Dummy variable key must be a nonempty string without NUL');
    if (keyBytes(key) > 128) throw new RangeError('Dummy variable keys are limited to 128 UTF-8 bytes');
    if (key === referenceKey) throw new TypeError('Dummy variable key __mintRageDummy is reserved by the bridge');
    return key;
};

export function createDummies(side, hooks = {}) {
    if (side !== 'server' && side !== 'client') throw new TypeError('Dummy side must be server or client');
    const server = side === 'server';
    const records = new Map();
    const wrappers = new WeakMap();
    const peers = new Map();
    let nextId = 1;
    let disposed = false;
    const active = () => {
        if (disposed || hooks.active?.() === false) throw new Error('MiNT RAGE bridge: dummy resource is stopped');
    };

    // Conservative wire budget includes update key names and leaves room for the event envelope.
    function copy(value) {
        let size = 0, nodes = 0;
        const visiting = new Set();
        function visit(item, depth) {
            size += 16;
            if (++nodes > 4096 || depth > 12) throw new RangeError('Dummy variables exceed nesting/node limits');
            if (typeof item === 'string') size += item.length * 3;
            if (item instanceof Uint8Array) size += item.byteLength;
            if (size > 48 * 1024) throw new RangeError('Dummy variables exceed the 48 KiB transport budget');
            if (typeof item === 'bigint' && (item < -(1n << 63n) || item >= (1n << 63n))) {
                throw new RangeError('Dummy bigint variables must fit a signed 64-bit integer');
            }
            if (item === null || ['string', 'boolean', 'bigint'].includes(typeof item)) return item;
            if (typeof item === 'number' && Number.isFinite(item)) return item;
            if (item === undefined && depth === 0) return item;
            if (typeof item !== 'object') throw new TypeError('Unsupported dummy variable value');
            if (item instanceof Uint8Array) return item.slice();
            const array = Array.isArray(item);
            if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
                // The bridge converter has already validated native entity references.
                if (hooks.toHost) return item;
                throw new TypeError('Dummy variables must be plain objects, arrays, vectors, or entities');
            }
            if (visiting.has(item)) throw new TypeError('Cyclic dummy variable value');
            visiting.add(item);
            const result = array ? [] : Object.create(null);
            const keys = Reflect.ownKeys(item);
            if (array && (keys.length !== item.length + 1 || keys.some(key => key !== 'length' && !/^(0|[1-9]\d*)$/.test(String(key))))) {
                throw new TypeError('Sparse or decorated arrays are not supported');
            }
            for (const key of keys) {
                if (array && key === 'length') continue;
                const descriptor = Object.getOwnPropertyDescriptor(item, key);
                if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)) {
                    throw new TypeError('Accessors, symbols and hidden properties are not supported');
                }
                if (keyBytes(key) > 128) throw new RangeError('Dummy object keys are limited to 128 UTF-8 bytes');
                if (key.includes('\0')) throw new TypeError('Dummy object keys must not contain NUL');
                size += key.length * 6 + 16;
                Object.defineProperty(result, key, { value: visit(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
            }
            visiting.delete(item);
            return result;
        }
        return visit(value, 0);
    }
    function metadata(value) {
        if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
            throw new TypeError('Dummy variables must be a plain object');
        }
        const result = copy(hooks.toHost ? hooks.toHost(value) : value);
        for (const key of Object.keys(result)) keyName(key);
        return result;
    }
    const read = value => hooks.fromHost ? hooks.fromHost(copy(value)) : copy(value);
    const changedKeys = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter(key => Object.hasOwn(before, key) !== Object.hasOwn(after, key) || before[key] !== after[key]);

    function notifyChanges(record, previous, keys) {
        let failure;
        for (const key of keys) {
            try { hooks.changed?.(key, record.wrapper, read(record.data[key]), read(previous[key])); }
            catch (error) { failure ??= error; }
        }
        if (failure) throw failure;
    }
    function sync(player) {
        active();
        if (!server) return unsupported('client dummy synchronization');
        if (!player || player.valid === false) { peers.delete(player); return; }
        const known = peers.get(player) ?? new Map();
        peers.set(player, known);
        let failure;
        for (const id of [...known.keys()]) {
            const record = records.get(id);
            if (record && (record.dimension === globalDimension || record.dimension === player.dimension)) continue;
            try { hooks.send?.(player, 'remove', id); known.delete(id); }
            catch (error) { failure ??= error; }
        }
        // ponytail: unpositioned dummy catalogs scan per ready player; batch by dimension if measured load warrants it.
        for (const record of records.values()) {
            if (record.dimension !== globalDimension && record.dimension !== player.dimension) continue;
            const previous = known.get(record.id);
            if (previous?.data === record.data && previous.dimension === record.dimension) continue;
            try {
                if (!previous) hooks.send?.(player, 'create', record.id, record.dummyType, record.dimension, copy(record.data));
                else hooks.send?.(player, 'update', record.id, record.dimension, copy(record.data), changedKeys(previous.data, record.data));
                known.set(record.id, { data: record.data, dimension: record.dimension });
            } catch (error) { failure ??= error; }
        }
        if (failure) throw failure;
    }
    function syncAll() {
        let failure;
        for (const player of hooks.players?.() ?? []) {
            try { sync(player); } catch (error) { failure ??= error; }
        }
        if (failure) throw failure;
    }
    function writable(record) {
        active();
        if (!server) return unsupported('client dummy mutation', 'create, update and destroy dummies in the server scripts');
        if (!record.valid) throw new Error('MiNT RAGE bridge: dummy is destroyed');
    }
    function update(record, values, remove = []) {
        writable(record);
        const previous = record.data;
        const replacement = Object.assign(Object.create(null), previous, metadata(values));
        for (const key of remove) delete replacement[keyName(key)];
        copy(replacement);
        const keys = changedKeys(previous, replacement);
        if (!keys.length) return;
        record.data = replacement;
        let failure;
        try { syncAll(); } catch (error) { failure = error; }
        try { notifyChanges(record, previous, keys); } catch (error) { failure ??= error; }
        if (failure) throw failure;
    }
    function make(id, dummyType, currentDimension, data) {
        const record = { id, dummyType, dimension: currentDimension, data, valid: true, wrapper: {} };
        const dummy = record.wrapper;
        wrappers.set(dummy, record);
        Object.defineProperties(dummy, {
            id: { enumerable: true, value: id },
            remoteId: { enumerable: true, value: id },
            type: { enumerable: true, value: 'dummy' },
            dummyType: { enumerable: true, value: dummyType },
            valid: { enumerable: true, get: () => record.valid },
            dimension: { enumerable: true, get: () => record.dimension, set: value => {
                writable(record);
                value = dimension(value);
                if (record.dimension === value) return;
                record.dimension = value;
                syncAll();
            } },
        });
        dummy.getVariable = key => read(record.data[keyName(key)]);
        dummy.getVariables = () => read(record.data);
        dummy.hasVariable = key => typeof key === 'string' && Object.hasOwn(record.data, key);
        dummy.setVariable = (key, value) => update(record, { [keyName(key)]: value });
        dummy.setVariables = values => update(record, values);
        dummy.deleteVariable = key => update(record, {}, [keyName(key)]);
        dummy.destroy = () => {
            writable(record);
            records.delete(id);
            record.valid = false;
            syncAll();
        };
        Object.defineProperty(dummy, 'data', { enumerable: true, value: new Proxy(Object.create(null), {
            get: (_, key) => typeof key === 'string' ? dummy.getVariable(key) : undefined,
            set: (_, key, value) => { dummy.setVariable(key, value); return true; },
            deleteProperty: (_, key) => { dummy.deleteVariable(key); return true; },
            has: (_, key) => dummy.hasVariable(key),
            ownKeys: () => Object.keys(record.data),
            getOwnPropertyDescriptor: (_, key) => dummy.hasVariable(key)
                ? { configurable: true, enumerable: true, writable: true, value: dummy.getVariable(key) } : undefined,
            defineProperty: () => unsupported('dummy.data property definitions', 'assign a variable or use setVariable'),
            preventExtensions: () => false,
            setPrototypeOf: () => false,
        }) });
        records.set(id, record);
        return record;
    }

    const pool = {
        get length() { return records.size; },
        get size() { return records.size; },
        at(id) { return records.get(id)?.wrapper ?? null; },
        atRemoteId(id) { return this.at(id); },
        exists(value) { return typeof value === 'number' ? records.has(value) : wrappers.get(value)?.valid === true; },
        toArray() { return [...records.values()].map(record => record.wrapper); },
        toArrayFast() { return this.toArray(); },
        forEach(callback) { this.toArray().forEach(callback); },
        forEachFast(callback) { this.forEach(callback); },
        apply(callback, ...args) { for (const dummy of this.toArray()) callback(dummy, ...args); },
        forEachByType(type, callback) { integer(type, 'Dummy type'); this.toArray().filter(dummy => dummy.dummyType === type).forEach(callback); },
        forEachInDimension(value, callback) { value = dimension(value); this.toArray().filter(dummy => dummy.dimension === value).forEach(callback); },
        [Symbol.iterator]() { return this.toArray()[Symbol.iterator](); },
        new(type, currentDimension = 0, data = {}) {
            active();
            if (!server) return unsupported('client dummies.new', 'create replicated dummies in the server scripts');
            integer(type, 'Dummy type'); currentDimension = dimension(currentDimension);
            const values = metadata(data);
            if (nextId > 0xffffffff) throw new RangeError('Dummy IDs exhausted');
            const record = make(nextId++, type, currentDimension, values);
            syncAll();
            return record.wrapper;
        },
    };
    function receive(operation, ...args) {
        active();
        if (server) return unsupported('server dummy receive');
        const id = integer(args[0], 'Dummy ID');
        if (operation === 'remove') {
            const record = records.get(id);
            if (!record) return;
            records.delete(id);
            record.valid = false;
            hooks.lifecycle?.('dummyEntityDestroyed', record.dummyType, record.wrapper);
            return;
        }
        if (operation === 'create') {
            const [, type, currentDimension, values] = args;
            integer(type, 'Dummy type');
            const canonicalDimension = dimension(currentDimension);
            const data = metadata(values);
            const existing = records.get(id);
            if (existing) {
                if (existing.dummyType !== type) throw new Error('Dummy type cannot change');
                existing.dimension = canonicalDimension;
                existing.data = data;
                return;
            }
            const record = make(id, type, canonicalDimension, data);
            hooks.lifecycle?.('dummyEntityCreated', type, record.wrapper);
            return;
        }
        if (operation !== 'update') throw new TypeError('Unknown dummy catalog operation');
        const [, currentDimension, values, keys] = args;
        const canonicalDimension = dimension(currentDimension);
        const data = metadata(values);
        if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string')) throw new TypeError('Invalid dummy variable update keys');
        const record = records.get(id);
        if (!record) return;
        const previous = record.data;
        record.data = data;
        record.dimension = canonicalDimension;
        notifyChanges(record, previous, [...new Set(keys)]);
    }
    function clear(notify = true) {
        const removed = [...records.values()];
        records.clear();
        for (const record of removed) record.valid = false;
        let failure;
        if (notify && server) {
            try { syncAll(); } catch (error) { failure = error; }
        } else if (notify) {
            for (const record of removed) {
                try { hooks.lifecycle?.('dummyEntityDestroyed', record.dummyType, record.wrapper); }
                catch (error) { failure ??= error; }
            }
        }
        peers.clear();
        if (failure) throw failure;
    }
    function convert(value, incoming) {
        if (value === null || typeof value !== 'object') return undefined;
        const record = wrappers.get(value);
        if (record) {
            if (incoming) return record.valid ? value : null;
            if (!record.valid || disposed) throw new Error('MiNT RAGE bridge: cannot send a destroyed dummy');
            return { [referenceKey]: record.id };
        }
        const keys = Reflect.ownKeys(value);
        if (keys.length !== 1 || keys[0] !== referenceKey) return undefined;
        if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return undefined;
        const descriptor = Object.getOwnPropertyDescriptor(value, referenceKey);
        if (!descriptor.enumerable || !('value' in descriptor)) throw new TypeError('Invalid dummy reference');
        integer(descriptor.value, 'Dummy reference ID');
        return incoming ? pool.at(descriptor.value) : undefined;
    }
    return {
        pool, sync, receive, clear, convert,
        forget: player => peers.delete(player),
        dispose() { clear(false); disposed = true; },
    };
}
