/**
 * App configuration, from one environment variable (put it in `.env.local`,
 * which git ignores):
 *
 *   EXPO_PUBLIC_BACKEND_URL=http://192.168.1.20:8080   # the Mac's Wi-Fi IP, same network as the phone
 *   EXPO_PUBLIC_BACKEND_URL=https://parchi-xyz.a.run.app  # or Rohit's deployed server
 *
 * Not set → the in-app mock backend (demo works with no server at all).
 * Expo inlines EXPO_PUBLIC_* at bundle time; restart `npx expo start` after changing it.
 */
export interface AppConfig {
  /** true = talk to the in-app mock backend; false = real WebSocket + REST. */
  USE_MOCK: boolean;
  API_URL: string;
  WS_URL: string;
  SHOP_ID: string;
}

const backendUrl = (process.env.EXPO_PUBLIC_BACKEND_URL ?? '')
  .trim()
  .replace(/\/+$/, '');

export const config: AppConfig = {
  USE_MOCK: backendUrl === '',
  API_URL: backendUrl,
  WS_URL: backendUrl.replace(/^http/, 'ws'),
  SHOP_ID: 'shop_demo_01',
};
