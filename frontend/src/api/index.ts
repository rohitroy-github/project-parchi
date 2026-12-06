import type { AppConfig } from '../config';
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
    return createMockBackend();
  }
  return {
    mode: 'live',
    transport: createWsTransport(
      `${cfg.WS_URL}/ws/voice/${encodeURIComponent(shopId)}`,
    ),
    rest: createRestApi(cfg.API_URL, shopId),
  };
}

export type { Backend } from './transport';
