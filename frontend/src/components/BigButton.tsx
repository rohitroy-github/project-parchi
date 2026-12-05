/**
 * BigButton — the gluestack Sign in submit button: 58 dp, 16 dp corners,
 * springs down a little when pressed. primary/accent = navy fill with white text
 * (primary adds the → arrow when it has no icon); outline = white with a
 * border, like the pattern's social buttons.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import {
  ACCENT,
  SPRING,
  accentShadow,
  colors,
  radius,
  space,
  touch,
} from '../theme';
import { Icon, type IconName } from './Icon';

export type BigButtonVariant = 'primary' | 'accent' | 'outline';

type Props = {
  label: string;
  onPress: () => void;
  variant?: BigButtonVariant;
  icon?: IconName;
  /** Custom leading element (e.g. the Google "G"), used instead of `icon`. */
  leading?: React.ReactNode;
  loading?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
  testID?: string;
};

export function BigButton({
  label,
  onPress,
  variant = 'primary',
  icon,
  leading,
  loading = false,
  disabled = false,
  accessibilityHint,
  testID,
}: Props) {
  const inactive = disabled || loading;
  const filled = variant !== 'outline';
  const fg = filled ? colors.onAccent : colors.ink;
  const scale = useSharedValue(1);
  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Pressable
      testID={testID}
      onPress={inactive ? undefined : onPress}
      onPressIn={() => {
        if (!inactive) scale.set(withSpring(0.97, SPRING));
      }}
      onPressOut={() => {
        scale.set(withSpring(1, SPRING));
      }}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      style={styles.slot}
    >
      <Animated.View
        style={[
          styles.base,
          filled ? styles.filled : styles.outline,
          disabled && !loading ? styles.disabled : null,
          pressStyle,
        ]}
      >
        {loading ? (
          <ActivityIndicator testID="big-button-spinner" color={fg} />
        ) : (
          <>
            {leading ??
              (icon ? (
                <Icon name={icon} size={20} color={fg} strokeWidth={2.6} />
              ) : null)}
            <Text style={[styles.label, { color: fg }]}>{label}</Text>
            {variant === 'primary' && !icon && !leading ? (
              <Icon name="arrow-right" size={18} color={fg} strokeWidth={2.4} />
            ) : null}
          </>
        )}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  slot: { alignSelf: 'stretch' },
  base: {
    minHeight: touch.button,
    borderRadius: radius.field,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignContent: 'center',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  filled: {
    backgroundColor: ACCENT,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.35)',
    ...accentShadow,
  },
  outline: {
    backgroundColor: colors.card,
    borderWidth: 1.5,
    borderColor: colors.rule,
  },
  label: {
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.2,
    textAlign: 'center',
  },
  disabled: { opacity: 0.5 },
});
