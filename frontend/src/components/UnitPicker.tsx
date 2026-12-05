/**
 * UnitPicker — a sliding segmented control: one white pill glides behind the
 * chosen unit (kg · gram · litre · packet · piece). Screen readers hear a
 * radio group, so each option says whether it's chosen.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { colors, radius } from '../theme';

const PAD = 4;

type Props<T extends string> = {
  options: readonly T[];
  value: T;
  onChange(value: T): void;
  labelFor(option: T): string;
  accessibilityLabel: string;
  testID?: string;
};

export function UnitPicker<T extends string>({
  options,
  value,
  onChange,
  labelFor,
  accessibilityLabel,
  testID,
}: Props<T>) {
  const reduceMotion = useReducedMotion();
  const [width, setWidth] = useState(0);
  const segment = width > 0 ? (width - PAD * 2) / options.length : 0;
  const index = Math.max(0, options.indexOf(value));
  const x = useSharedValue(0);

  useEffect(() => {
    const target = index * segment;
    x.set(
      reduceMotion
        ? target
        : withTiming(target, { duration: 220, easing: Easing.out(Easing.cubic) }),
    );
  }, [index, segment, reduceMotion, x]);

  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
  }));

  return (
    <View
      style={styles.wrap}
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
    >
      {segment > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.pill, { width: segment }, pillStyle]}
        />
      ) : null}
      {options.map(option => {
        const selected = option === value;
        return (
          <Pressable
            key={option}
            onPress={() => onChange(option)}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={labelFor(option)}
            style={styles.option}
            testID={testID ? `${testID}-${option}` : undefined}
          >
            <Text
              numberOfLines={1}
              style={[styles.text, selected ? styles.textSelected : null]}
            >
              {labelFor(option)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    backgroundColor: colors.bubble,
    borderRadius: radius.field,
    padding: PAD,
    minHeight: 56,
  },
  pill: {
    position: 'absolute',
    top: PAD,
    bottom: PAD,
    left: PAD,
    borderRadius: radius.field - PAD,
    backgroundColor: colors.card,
    shadowColor: colors.ink,
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  option: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  text: { fontSize: 15, fontWeight: '600', color: colors.inkMuted },
  textSelected: { color: colors.ink, fontWeight: '700' },
});
