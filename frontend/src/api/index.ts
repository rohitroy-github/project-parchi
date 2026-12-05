import type { AppConfig } from '../config';
import { createMockBackend } from './mock/mockBackend';
import { createRestApi } from './rest';
import type { Backend } from './transport';
import { createWsTransport } from './wsTransport';

/** Pick the mock or the real backend from config. */
export function createBackend(cfg: AppConfig): Backend {
  if (cfg.USE_MOCK) {
    return createMockBackend();
  }
  return {
    mode: 'live',
    transport: createWsTransport(
      `${cfg.WS_URL}/ws/voice/${encodeURIComponent(cfg.SHOP_ID)}`,
    ),
    rest: createRestApi(cfg.API_URL, cfg.SHOP_ID),
  };
}

export type { Backend } from './transport';
