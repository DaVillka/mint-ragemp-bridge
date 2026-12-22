'use strict';

// Self-contained so the optional preparation tool can embed this same handler in a bundle.
module.exports = function installClothesOffsets(mp, categories = () => [
    { Head: 0, Masks: 1, HairStyles: 2, Torsos: 3, Legs: 4, BagsAndParachutes: 5, Shoes: 6,
        Accessories: 7, Undershirts: 8, BodyArmors: 9, Decals: 10, Tops: 11 },
    { Hats: 0, Glasses: 1, Ears: 2, Watches: 6, Bracelets: 7 },
]) {
    let running = false;

    async function measure(modelName, clothes, props) {
        const player = mp.players.local;
        if (!player?.valid || !player.handle) throw new Error('Spawn the local player first');
        const { x, y, z } = player.position;
        const dimension = player.dimension;
        const model = mp.game.joaat(modelName);
        // LocalPed streams and releases its own model. Keep the spawn point away from the player.
        const ped = mp.peds.new(model, new mp.Vector3(x, y, z - 5), { dimension });
        try {
            const deadline = Date.now() + 10000;
            while (ped.valid) {
                if (!player.valid || !player.handle || player.dimension !== dimension) {
                    throw new Error('Local player left the dimension');
                }
                if (ped.handle) break;
                if (Date.now() >= deadline) throw new Error('Timed out loading ' + modelName);
                await mp.game.waitAsync(0);
            }
            if (!ped.valid || !(ped.handle > 0) || (ped.getModel() >>> 0) !== (model >>> 0)) {
                throw new Error('Unexpected local ped for ' + modelName);
            }
            ped.setVisible(false, false);
            ped.setCollision(false, false);
            ped.freezePosition(true);
            const rows = [];
            for (const [name, index] of Object.entries(clothes)) {
                rows.push([name, ped.getNumberOfDrawableVariations(index)]);
            }
            for (const [name, index] of Object.entries(props)) {
                rows.push([name, ped.getNumberOfPropDrawableVariations(index)]);
            }
            if (rows.some(([, count]) => !Number.isInteger(count) || count < 0)) {
                throw new Error('Invalid drawable count for ' + modelName);
            }
            return rows;
        } finally {
            if (ped.valid) ped.destroy();
        }
    }

    mp.events.add('clothes.getOffsets', async () => {
        if (running) return;
        running = true;
        try {
            const [clothes, props] = categories();
            const male = await measure('mp_m_freemode_01', clothes, props);
            const female = await measure('mp_f_freemode_01', clothes, props);
            for (const [label, rows] of [['MALE::', male], ['FEMALE::', female]]) {
                mp.console.logInfo(label, true);
                for (const [name, count] of rows) {
                    mp.console.logInfo('{ ClothesCategory.ClothesType.' + name + ' , ' + count + ',', true);
                }
            }
        } catch (error) {
            mp.console.logError('clothes.getOffsets: ' + error.message);
        } finally {
            running = false;
        }
    });
};
