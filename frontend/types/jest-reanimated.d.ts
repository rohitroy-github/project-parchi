// Reanimated's Jest matchers (registered by setUpTests() in jest.setup.js).
// Reanimated declares these only in a native-only file TypeScript doesn't load.
declare namespace jest {
  interface Matchers<R> {
    toHaveAnimatedStyle(
      style: Record<string, unknown>[] | Record<string, unknown>,
      config?: { shouldMatchAllProps?: boolean },
    ): R;
    toHaveAnimatedProps(props: Record<string, unknown>): R;
  }
}
