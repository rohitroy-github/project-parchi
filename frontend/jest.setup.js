/* global jest */
// safe-area-context 5.x ships its Jest mock as an ES module (`export default`),
// so require() returns { default: mock }. Unwrap it, or SafeAreaProvider is undefined.
jest.mock('react-native-safe-area-context', () => {
  const mock = require('react-native-safe-area-context/jest/mock');
  return mock.default ?? mock;
});

// AsyncStorage: the library's in-memory mock (tests that care inject their own store).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// Gesture handler: its own Jest setup (mocks the native module).
require('react-native-gesture-handler/jestSetup');
// GH 3.3 asks Worklets for the UI runtime in a microtask after loading. Under Jest,
// Worklets 0.13 uses its web stub, which throws. Tests don't need that runtime.
// (Jest loads lib/module; stack traces show src/ through source maps.)
jest.mock(
  'react-native-gesture-handler/lib/module/handlers/gestures/installUIRuntimeBindings',
  () => ({ installUIRuntimeBindings: () => {} }),
);

// Reanimated 4: real web implementation under Jest, with timers/animation helpers.
// Tests run as if the phone asks for reduced motion: the app's endless loops
// (sign-in blooms, mic ripples, typing dots) then stay still, so
// jest.runAllTimers() can finish.
jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated');
  return {
    __esModule: true,
    ...actual,
    default: actual.default,
    useReducedMotion: () => true,
  };
});
require('react-native-reanimated').setUpTests();

// Bottom sheet: the library's mock renders sheets inline, so tests check our
// ConfirmSheet content and buttons, not sheet physics (those are checked on a device).
// The mock sets `default` without `__esModule`, so default imports would get the whole object.
jest.mock('@gorhom/bottom-sheet', () => ({
  __esModule: true,
  ...require('@gorhom/bottom-sheet/mock'),
}));

// Lucide: the real package is ~5,000 icon modules, too slow to compile in Jest.
// Every icon becomes an empty View; icons are hidden from screen readers anyway.
jest.mock('lucide-react-native', () => {
  const React = require('react');
  const { View } = require('react-native');
  const icon = () => React.createElement(View);
  return new Proxy(
    { __esModule: true },
    {
      get: (target, key) => (key in target ? target[key] : icon),
    },
  );
});

// The app logs every normal step with console.info ("[Parchi] api: GET … → 200").
// Keep test output to warnings and errors; tests that check the steps read
// console.info's calls (clear them first).
global.console.info = jest.fn();
