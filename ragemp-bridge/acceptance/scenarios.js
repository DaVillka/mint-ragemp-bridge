export const channel = 'mint:ragemp:acceptance';
export const component = 11;

export async function runAcceptance({ mp, player, request, record, check, setCleanup }) {
    let vehicle, original, changed = false, cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        try {
            if (changed && player.valid) {
                if (player.setClothes(component, original.drawable, original.texture, original.palette) === false) {
                    throw new Error('Failed to restore original clothes');
                }
            }
        } finally { if (vehicle?.valid) vehicle.destroy(); }
    };
    setCleanup(cleanup);
    const step = async (name, action) => { check(); await action(); check(); record(name); };
    try {
        original = { ...player.getClothes(component) };
        const initial = await request('begin');
        for (const key of ['drawable', 'texture', 'palette']) {
            if (original[key] !== initial.clothes[key]) throw new Error('Server/client clothes differ before the test');
        }
        const dimension = player.dimension;
        const position = { x: player.position.x + 6, y: player.position.y, z: player.position.z + 2 };
        check();
        vehicle = mp.vehicles.new('blista', position, { dimension });
        vehicle.frozen = true;
        vehicle.collision = false;
        const visible = () => request('vehicle', { id: vehicle.id, visible: true });
        const hidden = () => request('vehicle', { id: vehicle.id, visible: false });
        await step('vehicle initial stream', visible);
        await step('player and streamed vehicle native getters', () => request('inspect', { id: vehicle.id }));
        await step('vehicle dimension out', async () => {
            vehicle.dimension = dimension === 2147483647 ? 2147483646 : 2147483647;
            await hidden();
        });
        await step('vehicle dimension return', async () => { vehicle.dimension = dimension; await visible(); });
        await step('vehicle distance out', async () => {
            // Use the opposite side of the map inside MiNT's world bounds.
            vehicle.position = { ...position, x: position.x >= 0 ? -8000 : 8000 };
            await hidden();
        });
        await step('vehicle distance return', async () => { vehicle.position = position; await visible(); });
        await step('local vehicle model/handle replacement', () => request('model'));
        await step('server clothes reach GTA', async () => {
            changed = true;
            if (player.setClothes(component, initial.drawable, 0, original.palette) === false) throw new Error('setClothes failed');
            await request('clothes', { drawable: initial.drawable, texture: 0, palette: original.palette });
        });
        cleanup();
        await step('original clothes restored', () => request('clothes', original));
    } finally {
        try { cleanup(); }
        finally { setCleanup(null); await request('end').catch(() => {}); }
    }
}
