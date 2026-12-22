export function createWorldClient(mint, natives) {
    const ipls = new Map();
    let weatherChanged = false;
    let disposed = false;

    function receive(kind, ...args) {
        if (disposed) return;
        if (kind === 'time') {
            if (args.length !== 3 || args.some((value, index) => !Number.isInteger(value)
                || value < 0 || value > (index === 0 ? 23 : 59))) return;
            natives.setClockTime(...args);
        } else if (kind === 'weather') {
            const [name, easeTime] = args;
            if (args.length !== 2 || typeof name !== 'string' || !/^[A-Z]{3,16}$/u.test(name)
                || !Number.isFinite(easeTime) || easeTime < 0) return;
            if (easeTime > 0) natives.setWeatherTypeOvertimePersist(name, easeTime / 1000);
            else natives.setWeatherTypeNowPersist(name);
            weatherChanged = true;
        } else if (kind === 'ipl') {
            const [name, enabled] = args;
            if (args.length !== 2 || typeof name !== 'string' || !name || name.length > 255
                || name.includes('\0') || typeof enabled !== 'boolean') return;
            if (!ipls.has(name)) ipls.set(name, natives.isIplActive(name));
            if (enabled) natives.requestIpl(name);
            else natives.removeIpl(name);
        }
    }

    mint.onServer('mint:ragemp:world', receive);
    return () => {
        if (disposed) return;
        disposed = true;
        let firstError;
        const attempt = callback => {
            try { callback(); }
            catch (error) { firstError ??= error; }
        };
        attempt(() => mint.offServer('mint:ragemp:world', receive));
        if (weatherChanged) attempt(() => natives.clearWeatherTypePersist());
        for (const [name, wasActive] of ipls) {
            attempt(() => wasActive ? natives.requestIpl(name) : natives.removeIpl(name));
        }
        ipls.clear();
        if (firstError !== undefined) throw firstError;
    };
}
