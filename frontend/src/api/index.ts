import type { AppConfig } from '../config';
import { log } from '../log';
import { createMockBackend } from './mock/mockBackend';
import { createRestApi } from './rest';
import type { Backend } from './transport';
import { createWsTransport } from './wsTransport';

/**
 * Pick the mock or the real backend from config. The real one talks to the
 * signed-in shopkeeper's shop (`shopId` from their profile).
 */
export function createBackend(
  cfg: AppConfig,
  shopId: string = cfg.SHOP_ID,
): Backend {
  if (cfg.USE_MOCK) {
    warnDemoModeOnce();
    return createMockBackend();
  }
  logBackendOnce(cfg.API_URL, shopId);
  return {
    mode: 'live',
    transport: createWsTransport(
      `${cfg.WS_URL}/ws/voice/${encodeURIComponent(shopId)}`,
    ),
    rest: createRestApi(cfg.API_URL, shopId),
  };
}

let warnedDemoMode = false;

/** Say once, in the console, that nothing here reaches the server. */
function warnDemoModeOnce() {
  if (warnedDemoMode) return;
  warnedDemoMode = true;
  log.warn(
    'config',
    'Demo mode: EXPO_PUBLIC_BACKEND_URL is not set, so accounts, ' +
      'stock and orders stay on this device and never reach the database. ' +
      'Set it in frontend/.env.local (or eas.json for an APK) and restart.',
  );
}

let loggedBackend = '';

/** Say which server and shop the app talks to (once per shop). */
function logBackendOnce(apiUrl: string, shopId: string) {
  const key = `${apiUrl} ${shopId}`;
  if (loggedBackend === key) return;
  loggedBackend = key;
  log.info('config', `using the backend at ${apiUrl} (shop ${shopId})`);
}

export type { Backend } from './transport';
