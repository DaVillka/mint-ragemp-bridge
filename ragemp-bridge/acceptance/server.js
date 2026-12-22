import * as mint from 'mint-server';
import { randomUUID } from 'node:crypto';
import { channel, runAcceptance } from './scenarios.js';

const mp = globalThis.mp;
if (!mp) throw new Error('Load the RAGE bridge before its acceptance scripts');
let running, stopped = false;

mint.on('consoleCommand', (command, args) => {
    if (command !== 'rageaccept') return;
    if (running) { mint.logWarning('RAGE acceptance is already running'); return; }
    if (args.length !== 1 || !/^[1-9]\d*$/.test(args[0])) { mint.logWarning('Usage: rageaccept <playerId>'); return; }
    const nativePlayer = mint.Player.getByID(Number(args[0]));
    if (!nativePlayer?.valid || !nativePlayer.isSpawned || nativePlayer.isDead || nativePlayer.vehicle) {
        mint.logWarning('Acceptance requires a connected, spawned player standing on foot'); return;
    }
    const player = mp.players.at(nativePlayer.id), token = randomUUID();
    const start = player.position, dimension = player.dimension;
    const session = { cleanup: null };
    running = session;
    const check = () => {
        if (stopped || !player.valid || nativePlayer.isDead || !nativePlayer.isSpawned) throw new Error('Acceptance participant is unavailable');
        if (player.dimension !== dimension || player.position.distance(start) > 20 || nativePlayer.vehicle) {
            throw new Error('Participant must stay on foot in the starting area/dimension');
        }
    };
    const request = async (operation, value = {}) => {
        if (stopped || !nativePlayer.valid) throw new Error('Acceptance stopped');
        let timer;
        try {
            const response = await Promise.race([
                nativePlayer.emitRpc(channel, token, nativePlayer.id, operation, value),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Client timeout: ${operation}`)), 20000); }),
            ]);
            if (response?.token !== token) throw new Error('Unexpected acceptance response');
            return response;
        } finally { clearTimeout(timer); }
    };
    mint.log(`RAGE acceptance ${token}: player ${nativePlayer.id}`);
    runAcceptance({ mp, player, request, check, setCleanup: fn => { session.cleanup = fn; },
        record: name => mint.log(`RAGE acceptance ${token}: PASS ${name}`),
    }).then(() => mint.log(`RAGE acceptance ${token}: PASS all scenarios`))
        .catch(error => mint.logError(`RAGE acceptance ${token}: FAIL ${error.stack ?? error}`))
        .finally(() => { if (running === session) running = null; });
});
mint.on('resourceStop', () => {
    stopped = true;
    try { running?.cleanup?.(); }
    catch (error) { mint.logError(`RAGE acceptance cleanup failed: ${error}`); }
});
