import * as mint from 'mint-client';
import * as natives from 'natives';
import { createClientBridge, installClientTimers } from './client.js';

if (globalThis.mp !== undefined) throw new Error('An mp API is already installed');
installClientTimers(mint);
const mp = createClientBridge(mint, natives);
globalThis.mp = mp;
export default mp;
