const prefix = 'mint:ragemp:platform:';
const text = value => typeof value === 'string' && !value.includes('\0');
const vector = value => value && Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z);
function integer(value, min, max) {
    if (typeof value === 'bigint') value = Number(value);
    if (Number.isInteger(value) && value >= min && value <= max) return value;
}

// Read back what GTA actually applied (notably, alpha can be quantized). Never undo
// a subsequent edit by a different resource or write to a replacement GTA handle.
function override(read, write) {
    const active = new Map();
    const same = (a, b) => a.every((value, index) => value === b[index]);
    function release(entity) {
        const previous = active.get(entity);
        active.delete(entity);
        if (!previous || !entity.valid || entity.scriptID !== previous.handle) return;
        if (same(previous.applied, read(entity, previous.handle))) write(entity, previous.handle, ...previous.before);
    }
    function set(entity, ...values) {
        if (!entity?.valid) return;
        const handle = entity.scriptID;
        if (!Number.isInteger(handle) || handle <= 0) return;
        const previous = active.get(entity);
        const current = read(entity, handle);
        const unchanged = previous?.handle === handle && same(previous.applied, current);
        // The same edit can arrive as both a live event and a synced metadata update.
        if (unchanged && same(previous.values, values)) return;
        const before = unchanged ? previous.before : current;
        write(entity, handle, ...values);
        active.set(entity, { handle, before, values, applied: read(entity, handle) });
    }
    return { set, release, forget: entity => active.delete(entity), keys: () => active.keys() };
}

export function createPlatformClient(mint, natives, game, chat, entities) {
    const ipls = new Map();
    const hidden = new Map();
    const ranges = new Map();
    const bindings = [];
    let rangeTick;
    let disposed = false;
    const is = (entity, type) => typeof type === 'function' && entity instanceof type;
    const alpha = override((_, id) => [natives.getEntityAlpha(id)],
        (_, id, value) => natives.setEntityAlpha(id, value, false));
    const livery = override((_, id) => [natives.getVehicleModKit(id), natives.getVehicleMod(id, 48),
        natives.getVehicleModVariation(id, 48)], (_, id, kit, index, variation) => {
        if (kit >= 0 && natives.getVehicleModKit(id) !== kit) natives.setVehicleModKit(id, kit);
        natives.setVehicleMod(id, 48, index, variation);
    });
    const invincible = override((_, id) => [!natives.getEntityCanBeDamaged(id)],
        (_, id, value) => natives.setEntityInvincible(id, value, false));
    const frozen = override(entity => [entity.frozen], (_, id, value) => natives.freezeEntityPosition(id, value));
    const overrides = [alpha, livery, invincible, frozen];

    function applyAlpha(entity, value) {
        if (!is(entity, mint.Player) && !is(entity, mint.Vehicle) && !is(entity, mint.Ped)) return;
        if (value == null) return alpha.release(entity);
        const amount = integer(value, 0, 255);
        if (amount !== undefined) alpha.set(entity, amount);
    }
    function applyLivery(entity, value) {
        if (!is(entity, mint.Vehicle)) return;
        if (value == null) return livery.release(entity);
        const index = integer(value, -1, 254);
        if (index !== undefined) livery.set(entity, 0, index, false);
    }
    function applyPedFlags(entity, flags) {
        if (!is(entity, mint.Ped)) return;
        if (flags != null && (!Array.isArray(flags) || flags.length !== 4
            || !flags.every(flag => typeof flag === 'boolean'))) return;
        // MiNT owns static/dynamic creation and network control. Do not disable its
        // static ped protections when the corresponding RAGE option is false.
        if (flags?.[1]) invincible.set(entity, true);
        else invincible.release(entity);
        if (flags?.[2]) frozen.set(entity, true);
        else frozen.release(entity);
    }

    function forgetRange(blip) {
        if (!ranges.delete(blip)) return;
        if (ranges.size === 0 && rangeTick !== undefined) {
            mint.clearEveryTick(rangeTick);
            rangeTick = undefined;
        }
    }
    function updateRanges() {
        const local = mint.Player.local;
        const origin = local?.valid ? local.pos : null;
        for (const [blip, state] of ranges) {
            if (!blip.valid) { forgetRange(blip); continue; }
            const pos = blip.pos;
            const far = !origin || (origin.x - pos.x) ** 2 + (origin.y - pos.y) ** 2
                + (origin.z - pos.z) ** 2 > state.squared;
            if (far && blip.visible) { blip.visible = false; state.hidden = true; }
            if (!far && state.hidden) { blip.visible = true; state.hidden = false; }
        }
    }
    function applyRange(blip, distance) {
        if (!is(blip, mint.Blip)) return;
        if (distance != null && (!Number.isFinite(distance) || distance < 0)) return;
        const state = ranges.get(blip);
        if (!distance) {
            forgetRange(blip);
            if (state?.hidden && blip.valid) blip.visible = true;
            return;
        }
        ranges.set(blip, { squared: distance ** 2, hidden: state?.hidden ?? false });
        if (rangeTick === undefined) rangeTick = mint.everyTick(updateRanges);
    }

    const metadata = new Map([
        [prefix + 'alpha', applyAlpha], [prefix + 'liveryMod', applyLivery],
        [prefix + 'pedFlags', applyPedFlags], [prefix + 'blipDrawDistance', applyRange],
    ]);
    function refresh(entity) {
        if (!entity?.valid || typeof entity.getSyncedMeta !== 'function') return;
        function read(name) {
            const key = prefix + name;
            const value = entity.getSyncedMeta(key);
            if (value != null) metadata.get(key)(entity, value);
        }
        if (is(entity, mint.Blip)) return read('blipDrawDistance');
        if (is(entity, mint.Vehicle)) read('liveryMod');
        else if (is(entity, mint.Ped)) read('pedFlags');
        else if (!is(entity, mint.Player)) return;
        read('alpha');
    }
    function forget(entity) {
        for (const entry of overrides) entry.forget(entity);
        forgetRange(entity);
    }
    function notify(message, flashing, picture) {
        if (!text(message) || typeof flashing !== 'boolean') return;
        game.ui.beginTextCommandThefeedPost('STRING');
        game.ui.addTextComponentSubstringPlayerName(message);
        if (picture) natives.endTextCommandThefeedPostMessagetext(...picture);
        game.ui.drawNotification(flashing, true);
    }
    function ipl(name, enabled) {
        if (enabled) natives.requestIpl(name);
        else natives.removeIpl(name);
    }
    function on(name, callback, server = false) {
        if (server) mint.onServer(prefix + name, callback);
        else mint.on(name, callback);
        bindings.push(() => server ? mint.offServer(prefix + name, callback) : mint.off(name, callback));
    }
    function server(name, callback) { on(name, callback, true); }
    server('chat', message => { if (text(message)) chat.api.push(message); });
    server('notification', (message, flashing) => notify(message, flashing));
    server('pictureNotification', (pic, sender, subject, message, flashing, iconType) => {
        const icon = integer(iconType, 0, 255);
        if (icon === undefined || !text(pic) || !pic || !text(sender) || !text(subject)) return;
        notify(message, flashing, [pic, pic, flashing, icon, sender, subject]);
    });
    server('velocity', value => {
        const local = mint.Player.local;
        const id = local?.valid && local.scriptID;
        if (Number.isInteger(id) && id > 0 && vector(value)) natives.setEntityVelocity(id, value.x, value.y, value.z);
    });
    server('entityAlpha', (entity, value) => {
        if (value != null) applyAlpha(entities.unwrap(entity), value);
    });
    server('vehicleMod', (entity, category, value) => {
        if (integer(category, 48, 48) === 48 && value != null) applyLivery(entities.unwrap(entity), value);
    });
    server('ipl', (name, enabled) => {
        if (!text(name) || !name || name.length > 255 || typeof enabled !== 'boolean') return;
        if (!ipls.has(name)) ipls.set(name, natives.isIplActive(name));
        ipl(name, enabled);
    });
    server('hideProp', (model, pos, radius) => {
        const hash = integer(model, 0, 0xffffffff);
        if (hash === undefined || !vector(pos) || !Number.isFinite(radius) || radius <= 0) return;
        const args = [pos.x, pos.y, pos.z, radius, hash, false];
        const key = args.join(',');
        if (hidden.has(key)) return;
        natives.createModelHideExcludingScriptObjects(...args);
        hidden.set(key, args);
    });
    on('syncedMetaChange', (entity, key, value) => metadata.get(key)?.(entity, value));
    on('gameEntityCreate', refresh);
    on('baseObjectCreate', entity => { if (is(entity, mint.Blip)) refresh(entity); });
    on('entityModelChange', refresh);
    on('spawned', () => refresh(mint.Player.local));
    on('gameEntityDestroy', forget);
    on('baseObjectRemove', forget);
    on('disconnect', release);
    for (const entity of mint.Entity?.streamedIn ?? []) refresh(entity);
    for (const blip of mint.Blip?.all ?? []) refresh(blip);

    function release() {
        let firstError;
        const attempt = callback => {
            try { callback(); }
            catch (error) { firstError ??= error; }
        };
        if (disposed) for (const unbind of bindings.splice(0)) attempt(unbind);
        for (const [name, active] of ipls) attempt(() => ipl(name, active));
        ipls.clear();
        for (const args of hidden.values()) attempt(() => natives.removeModelHide(...args));
        hidden.clear();
        for (const entry of overrides) {
            for (const entity of entry.keys()) attempt(() => entry.release(entity));
        }
        for (const blip of ranges.keys()) attempt(() => applyRange(blip, 0));
        if (firstError !== undefined) throw firstError;
    }
    return () => {
        if (disposed) return;
        disposed = true;
        release();
    };
}
