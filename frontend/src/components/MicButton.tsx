/**
 * MicButton — idle / listening / thinking. A yellow gradient disc with a soft
 * glow (gluestack accent styling). While listening it turns navy and two rings
 * ripple out from it; while thinking it shows a spinner. No ripples when the
 * phone asks for reduced motion. The word under it always says what's
 * happening, so colour is never the only signal.
 */
import React, { useEffect } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { HIGHLIGHT, SPRING, colors, highlightShadow, space, touch } from '../theme';
import { Icon } from './Icon';

export type MicState = 'idle' | 'listening' | 'thinking';

type Props = {
  state: MicState;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  size?: number;
};

function Ripple({ t, size }: { t: SharedValue<number>; size: number }) {
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 1], [0.45, 0]),
    transform: [{ scale: interpolate(t.value, [0, 1], [1, 1.7]) }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ripple,
        { width: size, height: size, borderRadius: size / 2 },
        style,
      ]}
    />
  );
}

export function MicButton({
  state,
  label,
  onPress,
  disabled,
  size = touch.micHome,
}: Props) {
  const reduceMotion = useReducedMotion();
  const listening = state === 'listening';
  const r1 = useSharedValue(0);
  const r2 = useSharedValue(0);
  const scale = useSharedValue(1);

  useEffect(() => {
    if (listening && !reduceMotion) {
      const loop = withRepeat(
        withTiming(1, { duration: 1400, easing: Easing.out(Easing.quad) }),
        -1,
      );
      r1.value = loop;
      r2.value = withDelay(700, loop);
    } else {
      cancelAnimation(r1);
      cancelAnimation(r2);
      r1.value = 0;
      r2.value = 0;
    }
  }, [listening, reduceMotion, r1, r2]);

  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <View style={styles.wrap}>
      <View style={[styles.stage, { width: size * 1.7, height: size * 1.25 }]}>
        {listening ? (
          <>
            <Ripple t={r1} size={size} />
            <Ripple t={r2} size={size} />
          </>
        ) : null}
        <Pressable
          onPress={onPress}
          onPressIn={() => scale.set(withSpring(0.94, SPRING))}
          onPressOut={() => scale.set(withSpring(1, SPRING))}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{
            disabled: Boolean(disabled),
            busy: state === 'thinking',
          }}
          testID="mic-button"
        >
          <Animated.View
            style={[
              styles.disc,
              { width: size, height: size, borderRadius: size / 2 },
              disabled ? styles.disabled : null,
              pressStyle,
            ]}
          >
            {listening ? (
              <View
                style={[
                  StyleSheet.absoluteFill,
                  styles.listeningFill,
                  { borderRadius: size / 2 },
                ]}
              />
            ) : (
              <LinearGradient
                colors={[colors.highlightLight, HIGHLIGHT, colors.highlightDark]}
                start={{ x: 0.15, y: 0 }}
                end={{ x: 0.85, y: 1 }}
                style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }]}
              />
            )}
            {state === 'thinking' ? (
              <ActivityIndicator color={colors.onHighlight} size="large" />
            ) : (
              <Icon
                name={listening ? 'stop' : 'mic'}
                size={size * 0.38}
                color={listening ? colors.onAccent : colors.onHighlight}
                strokeWidth={2.2}
              />
            )}
          </Animated.View>
        </Pressable>
      </View>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: space.xs },
  stage: { alignItems: 'center', justifyContent: 'center' },
  ripple: { position: 'absolute', backgroundColor: HIGHLIGHT },
  disc: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.45)',
    ...highlightShadow,
  },
  listeningFill: { backgroundColor: colors.ink },
  disabled: { opacity: 0.5 },
  label: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
    textAlign: 'center',
  },
});
