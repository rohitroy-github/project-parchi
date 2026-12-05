import { createElement } from 'react';
import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent sets things up for both Expo Go and native builds.
// App takes an optional `backend` (tests pass a mock), so the root renders it
// with no props rather than handing App to Expo directly.
registerRootComponent(() => createElement(App));
