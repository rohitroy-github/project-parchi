/**
 * Smoke test: each UI library from plan T4 loads and renders under Jest.
 * Native behaviour (gestures, animation frames, sheet physics) is checked on a device.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';
import BottomSheet, { BottomSheetView } from '@gorhom/bottom-sheet';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';

jest.useFakeTimers();

test('bottom tabs render labels and switch tabs', async () => {
  const Tab = createBottomTabNavigator();
  const Bolo = () => <Text>bolo screen</Text>;
  const Maal = () => <Text>maal screen</Text>;
  await render(
    <NavigationContainer>
      <Tab.Navigator>
        <Tab.Screen name="Bolo" component={Bolo} />
        <Tab.Screen name="Maal" component={Maal} />
      </Tab.Navigator>
    </NavigationContainer>,
  );
  expect(screen.getByText('bolo screen')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: /Maal/ }));
  expect(screen.getByText('maal screen')).toBeTruthy();
});

test('reanimated shared values and animated styles work', async () => {
  let grow: () => void = () => {};
  function Pulse() {
    const scale = useSharedValue(1);
    grow = () => {
      scale.value = withTiming(1.2, { duration: 200 });
    };
    const style = useAnimatedStyle(() => ({
      transform: [{ scale: scale.value }],
    }));
    return <Animated.View testID="pulse" style={style} />;
  }
  await render(<Pulse />);
  await act(async () => {
    grow();
    jest.advanceTimersByTime(300);
  });
  expect(screen.getByTestId('pulse')).toHaveAnimatedStyle({
    transform: [{ scale: 1.2 }],
  });
});

test('gesture handler detector renders its child', async () => {
  const tap = Gesture.Tap();
  await render(
    <GestureHandlerRootView>
      <GestureDetector gesture={tap}>
        <View>
          <Text>tap me</Text>
        </View>
      </GestureDetector>
    </GestureHandlerRootView>,
  );
  expect(screen.getByText('tap me')).toBeTruthy();
});

test('bottom sheet (mocked) renders its content', async () => {
  await render(
    <BottomSheet snapPoints={['50%']}>
      <BottomSheetView>
        <Text>Order pakka karein?</Text>
      </BottomSheetView>
    </BottomSheet>,
  );
  expect(screen.getByText('Order pakka karein?')).toBeTruthy();
});

test('material icons render with an accessibility label', async () => {
  await render(
    <MaterialIcons
      name="local-shipping"
      size={32}
      accessibilityLabel="Order"
    />,
  );
  expect(screen.getByLabelText('Order')).toBeTruthy();
});
