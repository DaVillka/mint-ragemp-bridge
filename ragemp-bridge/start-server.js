import mp from './server-entry.js';
import { loadServerPackages } from './server-loader.js';

try {
    loadServerPackages(new URL('./gamemode/packages/', import.meta.url));
} catch (error) {
    try { mp.dispose(); } catch { /* Preserve the startup error. */ }
    delete globalThis.mp;
    throw error;
}
