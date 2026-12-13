import dns from 'node:dns';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
if (config.xianyuPreferIpv4 !== false) {
  try { dns.setDefaultResultOrder('ipv4first'); } catch { /* ignore unsupported runtimes */ }
}
const runtime = createApp(config);
await runtime.listen();
console.log(`xianyu-agent-server listening on ${runtime.config.host}:${runtime.config.port} repairMode=${runtime.autoReplyRepair.currentMode} primaryRoute=${runtime.autoReplyRepair.currentMode === 'enforce' ? 'repair' : 'compatibility'} verificationBrowser=${runtime.config.xianyuVerificationBrowserMode} verificationSlider=${runtime.config.xianyuVerificationSliderMode} verificationHeadless=${runtime.config.xianyuVerificationBrowserHeadless} sessionKeepalive=${runtime.config.xianyuSessionKeepaliveEnabled !== false} preferIpv4=${runtime.config.xianyuPreferIpv4 !== false}`);

const shutdown = async (signal: string) => { console.log(`received ${signal}, shutting down`); await runtime.close(); process.exit(0); };
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
