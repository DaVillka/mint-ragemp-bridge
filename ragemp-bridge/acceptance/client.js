import * as mint from 'mint-client';
import * as natives from 'natives';

const channel = 'mint:ragemp:acceptance';
const component = 11;

const mp = globalThis.mp;
if (!mp) throw new Error('Load the RAGE bridge before its acceptance scripts');
let session;
const clear = () => {
    if (session?.vehicle?.valid) session.vehicle.destroy();
    session = null;
};
const clothes = () => {
    const handle = mint.Player.local.scriptID;
    if (!handle) throw new Error('Local player has no GTA handle');
    return { drawable: natives.getPedDrawableVariation(handle, component),
        texture: natives.getPedTextureVariation(handle, component), palette: natives.getPedPaletteVariation(handle, component) };
};
async function wait(run, predicate) {
    const deadline = Date.now() + 8000;
    while (true) {
        if (session !== run || Date.now() > run.deadline) throw new Error('Acceptance run expired');
        const value = predicate();
        if (value) return value;
        if (Date.now() > deadline) throw new Error('GTA state did not converge within 8 seconds');
        await new Promise(resolve => mint.setTimeout(resolve, 50));
    }
}
mint.onRpc(channel, async (token, participant, operation, value) => {
    if (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token) || participant !== mint.Player.local.remoteID) {
        throw new Error('Invalid acceptance participant/token');
    }
    if (operation === 'begin') {
        if (session && Date.now() <= session.deadline) throw new Error('Acceptance run is already active');
        clear();
        const local = mint.Player.local;
        if (!local.scriptID || local.isDead || ![1885233650, 2627665880].includes(local.model)) {
            throw new Error('Clothing acceptance requires a spawned freemode player');
        }
        const original = clothes();
        const count = natives.getNumberOfPedDrawableVariations(local.scriptID, component);
        if (count < 2) throw new Error('No alternate clothing drawable available');
        session = { token, deadline: Date.now() + 180000, vehicle: null };
        return { token, clothes: original, drawable: (original.drawable + 1) % count };
    }
    const run = session;
    if (!run || run.token !== token) throw new Error('Unknown acceptance run');
    if (operation === 'end') { clear(); return { token }; }
    if (operation === 'vehicle') {
        if (!Number.isInteger(value.id) || value.id <= 0 || typeof value.visible !== 'boolean') throw new Error('Invalid vehicle probe');
        await wait(run, () => {
            const vehicle = mp.vehicles.atRemoteId(value.id);
            return !!(vehicle?.valid && vehicle.handle) === value.visible;
        });
    } else if (operation === 'inspect') {
        if (!Number.isInteger(value.id) || value.id <= 0) throw new Error('Invalid inspect probe');
        const vehicle = mp.vehicles.atRemoteId(value.id);
        const player = mp.players.local;
        if (!vehicle?.valid || !vehicle.handle || vehicle.getModel() !== mint.hash('blista')
            || vehicle.getModel() !== natives.getEntityModel(vehicle.handle)
            || vehicle.getNumberPlateText() !== natives.getVehicleNumberPlateText(vehicle.handle)
            || vehicle.getNumberPlateTextIndex() !== natives.getVehicleNumberPlateTextIndex(vehicle.handle)
            || vehicle.isAnySeatEmpty() !== natives.areAnyVehicleSeatsFree(vehicle.handle)
            || vehicle.isSeatFree(-1) !== natives.isVehicleSeatFree(vehicle.handle, -1, false)) {
            throw new Error('Streamed vehicle getters differ from GTA');
        }
        if (player.getModel() !== natives.getEntityModel(player.handle)
            || player.isDiving() !== natives.isPedDiving(player.handle)
            || player.getStealthMovement() !== natives.getPedStealthMovement(player.handle)
            || typeof player.isEvasiveDiving() !== 'boolean'
            || typeof mp.system.isFocused !== 'boolean' || typeof mp.system.isFullscreen !== 'boolean') {
            throw new Error('Player or game window getters differ from GTA');
        }
    } else if (operation === 'clothes') {
        if (!['drawable', 'texture', 'palette'].every(key => Number.isInteger(value[key]) && value[key] >= 0)) throw new Error('Invalid clothes probe');
        await wait(run, () => { const actual = clothes(); return Object.keys(actual).every(key => actual[key] === value[key]); });
    } else if (operation === 'model') {
        const p = mp.players.local.position;
        const vehicle = run.vehicle = mp.vehicles.new('blista', { x: p.x + 8, y: p.y, z: p.z + 3 }, { dimension: mp.players.local.dimension });
        try {
            const before = await wait(run, () => vehicle.handle);
            vehicle.freezePosition(true);
            vehicle.setCollision(false, false);
            vehicle.model = mint.hash('asea');
            await wait(run, () => vehicle.handle && vehicle.handle !== before
                && natives.getEntityModel(vehicle.handle) === mint.hash('asea'));
        } finally { if (vehicle.valid) vehicle.destroy(); run.vehicle = null; }
    } else throw new Error('Unknown acceptance operation');
    return { token };
});
mint.on('resourceStop', clear);
mint.on('disconnect', clear);
