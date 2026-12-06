/**
 * App configuration, from one environment variable (put it in `.env.local`,
 * which git ignores):
 *
 *   EXPO_PUBLIC_BACKEND_URL=http://192.168.1.20:8080   # the Mac's Wi-Fi IP, same network as the phone
 *   EXPO_PUBLIC_BACKEND_URL=https://parchi-xyz.a.run.app  # or Rohit's deployed server
 *
 * Not set → the in-app mock backend (demo works with no server at all).
 * Expo inlines EXPO_PUBLIC_* at bundle time; restart `npx expo start` after changing it.
 *
 * In a browser, a local-network backend address is pointed at the host the page
 * was opened from (same port), so a Mac whose Wi-Fi IP changes keeps working.
 */
export interface AppConfig {
  /** true = talk to the in-app mock backend; false = real WebSocket + REST. */
  USE_MOCK: boolean;
  API_URL: string;
  WS_URL: string;
  SHOP_ID: string;
}

const LOCAL_HOST =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

/**
 * Swap a local-network backend host for the page's own host (web only).
 * Deployed (public) backends and non-web platforms are left as configured.
 */
export function resolveBackendUrl(raw: string, pageHost?: string): string {
  const url = raw.trim().replace(/\/+$/, '');
  if (!url || !pageHost) return url;
  const match = url.match(/^(https?:\/\/)([^/:]+)(.*)$/);
  if (!match || !LOCAL_HOST.test(match[2])) return url;
  return `${match[1]}${pageHost}${match[3]}`;
}

const pageHost =
  typeof window !== 'undefined' && window.location?.hostname
    ? window.location.hostname
    : undefined;

const backendUrl = resolveBackendUrl(
  process.env.EXPO_PUBLIC_BACKEND_URL ?? '',
  pageHost,
);

export const config: AppConfig = {
  USE_MOCK: backendUrl === '',
  API_URL: backendUrl,
  WS_URL: backendUrl.replace(/^http/, 'ws'),
  SHOP_ID: 'shop_demo_01',
};
