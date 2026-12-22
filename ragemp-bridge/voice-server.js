export function createVoiceServer(mint, active) {
    const speakers = new Map();
    let guard;

    function checkPlayers(speaker, listener, distance) {
        active();
        if (!(speaker instanceof mint.Player) || !(listener instanceof mint.Player)
            || !speaker.valid || !listener.valid) throw new TypeError('Voice requires two connected players');
        if (speaker === listener) throw new Error('A player cannot be their own voice listener');
        if (!Number.isFinite(distance) || distance < 0) throw new RangeError('Expected a nonnegative voice distance');
    }

    function start() {
        // Any MiNT channel disables its automatic proximity fallback. Keep this mode until dispose.
        guard ??= new mint.VoiceChannel(false, 0);
    }

    function removeRoute(speaker, distance, route) {
        if (route.channel.valid) route.channel.destroy();
        const routes = speakers.get(speaker);
        routes.delete(distance);
        if (!routes.size) speakers.delete(speaker);
    }

    return {
        enableVoiceTo(speaker, listener, distance = 0) {
            checkPlayers(speaker, listener, distance);
            // A phone call can overlap proximity. MiNT resolves the non-spatial route first.
            const routes = speakers.get(speaker) ?? new Map();
            let route = routes.get(distance);
            if (route?.listeners.has(listener)) return;
            const wasStarted = guard !== undefined;
            start();
            let channel;
            try {
                if (!route) {
                    channel = new mint.VoiceChannel(distance > 0, distance);
                    route = { channel, listeners: new Set() };
                    channel.addPlayer(speaker);
                }
                // Updates are synchronous; the next MiNT routing tick sees only the muted listener.
                route.channel.addPlayer(listener);
                try { route.channel.mutePlayer(listener); }
                catch (error) { route.channel.removePlayer(listener); throw error; }
                route.listeners.add(listener);
                routes.set(distance, route);
                speakers.set(speaker, routes);
            } catch (error) {
                if (channel?.valid) channel.destroy();
                if (!wasStarted && guard?.valid) { guard.destroy(); guard = undefined; }
                throw error;
            }
        },
        disableVoiceTo(speaker, listener, distance = 0) {
            checkPlayers(speaker, listener, distance);
            start();
            const route = speakers.get(speaker)?.get(distance);
            if (!route?.listeners.has(listener)) return;
            route.channel.removePlayer(listener);
            route.listeners.delete(listener);
            if (!route.listeners.size) removeRoute(speaker, distance, route);
        },
        voiceListeners(speaker) {
            active();
            const players = new Set();
            for (const route of speakers.get(speaker)?.values() ?? []) {
                for (const player of route.listeners) if (player.valid) players.add(player);
            }
            return [...players];
        },
        disconnect(player) {
            for (const [speaker, routes] of speakers) {
                // MiNT removes disconnected members before raising playerDisconnect; stale handles reject methods.
                for (const [distance, route] of routes) {
                    route.listeners.delete(player);
                    if (speaker === player || !route.listeners.size) removeRoute(speaker, distance, route);
                }
            }
        },
        dispose() {
            for (const [speaker, routes] of speakers) {
                for (const [distance, route] of routes) removeRoute(speaker, distance, route);
            }
            if (guard?.valid) guard.destroy();
            guard = undefined;
        },
    };
}
