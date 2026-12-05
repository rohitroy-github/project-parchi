# Parchi (Expo)

Voice-first app for kirana shops. Demo flow: **Sign up / Login → mic → "20 kilo cheeni order kar do" → Parchi (Gemini, via the backend) stages the order and asks "…bhej doon?" → Haan → sent.**

Expo SDK 58 · React Native 0.88 · spec in [`SPEC.md`](SPEC.md) · tasks in [`tasks/todo.md`](tasks/todo.md).

## Run it

```bash
npm install
npx expo start          # scan the QR with Expo Go (Android), or press w for the browser
npm test                # Jest
npm run typecheck
npm run lint
```

- **No backend set** → the in-app mock answers (shows "Demo mode"). The whole flow works.
- **Real backend** → create `.env.local` (git ignores it) and restart `npx expo start`:
  ```
  EXPO_PUBLIC_BACKEND_URL=http://<Mac's Wi-Fi IP>:8080
  ```
  The backend must listen on the network (`--host 0.0.0.0`) and have `GOOGLE_API_KEY` set, or the voice socket closes.
  A deployed backend URL (`https://…`) works the same way.

## Speaking (speech-to-text)

| Where | Mic | Typing / chips |
|---|---|---|
| Expo Go | not available (native module missing) | ✓ |
| Browser (Chrome) | ✓ browser speech recognition | ✓ |
| APK from EAS (below) | ✓ phone speech recognition | ✓ |

Build an installable APK in Expo's cloud (no Android Studio needed). The project is linked to the
Expo account `aditijaiswal189` (project `parchi`):

```bash
EAS_NO_VCS=1 npx eas-cli@latest build -p android --profile preview
```

`EAS_NO_VCS=1` because this folder isn't a git repository; `.easignore` (a copy of `.gitignore`) decides
what gets uploaded. Builds and download links: https://expo.dev/accounts/aditijaiswal189/projects/parchi/builds

The backend URL is baked in at build time. No `EXPO_PUBLIC_BACKEND_URL` = the in-app mock ("Demo mode").
For the real backend, add it under `build.preview.env` in [`eas.json`](eas.json) before building
(EAS refuses an empty value, so leave the key out for the mock). Cloud builds don't see `.env.local`.
The phone must be able to reach that URL: a deployed `https://` backend is the safest for the video.
