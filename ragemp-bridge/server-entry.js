import * as mint from 'mint-server';
import { createServerBridge } from './server.js';

if (globalThis.mp !== undefined) throw new Error('An mp API is already installed');
const mp = createServerBridge(mint);
globalThis.mp = mp;
export default mp;
