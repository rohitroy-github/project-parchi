/**
 * TextField — the gluestack Sign in "Field": a 60 dp white box whose label sits
 * inside and floats up when the field is focused or filled; the border turns
 * accent on focus and red on error; a tick shows when the value is valid.
 * Errors show under the field (never a pop-up). Optional show/hide for
 * passwords and a mic that fills the field by voice.
 */
import React, { useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  ZoomIn,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { ACCENT, colors, radius, space } from '../theme';
import { Icon, iconSize } from './Icon';

type Props = Omit<
  TextInputProps,
  'style' | 'secureTextEntry' | 'placeholderTextColor'
> & {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  error?: string;
  /** Shows the accent tick (e.g. a well-formed email). */
  valid?: boolean;
  /** Password field: hidden by default, with a show/hide button. */
  secure?: boolean;
  /** Adds a mic button that fills the field by voice. */
  mic?: { onPress: () => void; listening?: boolean };
  /** React 19 passes refs as props; used to focus the first bad field (SPEC A7). */
  ref?: React.Ref<React.ComponentRef<typeof TextInput>>;
};

export function TextField({
  label,
  error,
  valid = false,
  secure = false,
  mic,
  ref,
  value,
  onFocus,
  onBlur,
  ...input
}: Props) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState(true);
  const [focused, setFocused] = useState(false);
  const lift = useSharedValue(value ? 1 : 0);
  const ring = useSharedValue(0);

  useEffect(() => {
    lift.value = withTiming(focused || value ? 1 : 0, {
      duration: 180,
      easing: Easing.out(Easing.cubic),
    });
    ring.value = withTiming(focused ? 1 : 0, { duration: 180 });
  }, [focused, value, lift, ring]);

  const labelStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: interpolate(lift.value, [0, 1], [0, -11]) },
      { scale: interpolate(lift.value, [0, 1], [1, 0.8]) },
    ],
  }));
  const boxStyle = useAnimatedStyle(() => ({
    borderColor: error
      ? colors.danger
      : interpolateColor(ring.value, [0, 1], [colors.rule, ACCENT]),
    shadowOpacity: ring.value * 0.18,
  }));

  return (
    <View style={styles.wrap}>
      <Animated.View style={[styles.field, boxStyle]}>
        <View style={styles.body}>
          <Animated.Text
            pointerEvents="none"
            numberOfLines={1}
            style={[
              styles.label,
              { color: focused ? colors.ink : colors.inkMuted },
              labelStyle,
            ]}
          >
            {label}
          </Animated.Text>
          <TextInput
            ref={ref}
            {...input}
            value={value}
            onFocus={e => {
              setFocused(true);
              onFocus?.(e);
            }}
            onBlur={e => {
              setFocused(false);
              onBlur?.(e);
            }}
            accessibilityLabel={label}
            accessibilityHint={error}
            secureTextEntry={secure && hidden}
            // A shown password is plain text: stop the keyboard capitalising or
            // correcting it, or sign-up and login would get different passwords.
            {...(secure
              ? {
                  autoCapitalize: 'none',
                  autoCorrect: false,
                  spellCheck: false,
                }
              : null)}
            placeholderTextColor={colors.faint}
            selectionColor={ACCENT}
            style={[
              styles.input,
              Platform.OS === 'web'
                ? ({ outlineStyle: 'none' } as object)
                : null,
            ]}
          />
        </View>
        {valid && !secure && !mic ? (
          <Animated.View entering={ZoomIn.duration(200)} style={styles.tick}>
            <Icon
              name="check"
              size={13}
              color={colors.onAccent}
              strokeWidth={3}
            />
          </Animated.View>
        ) : null}
        {secure ? (
          <Pressable
            onPress={() => setHidden(h => !h)}
            accessibilityRole="button"
            accessibilityLabel={
              hidden ? t('field.showPassword') : t('field.hidePassword')
            }
            hitSlop={10}
            style={styles.action}
          >
            <Icon
              name={hidden ? 'visibility' : 'visibility-off'}
              size={20}
              color={colors.inkMuted}
            />
          </Pressable>
        ) : null}
        {mic ? (
          <Pressable
            onPress={mic.onPress}
            accessibilityRole="button"
            accessibilityLabel={t('voice.micLabel')}
            accessibilityState={{ busy: Boolean(mic.listening) }}
            hitSlop={10}
            style={styles.action}
          >
            <Icon
              name="mic"
              size={20}
              color={mic.listening ? colors.marigoldDeep : colors.inkMuted}
            />
          </Pressable>
        ) : null}
      </Animated.View>
      {error ? (
        <Animated.View
          entering={FadeInDown.duration(180)}
          style={styles.errorRow}
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          <Icon name="error" size={iconSize.small} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch' },
  field: {
    height: 60,
    borderRadius: radius.field,
    borderWidth: 1.5,
    backgroundColor: colors.card,
    paddingHorizontal: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    shadowColor: ACCENT,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
  },
  body: { flex: 1, height: '100%', justifyContent: 'center' },
  label: {
    position: 'absolute',
    left: 0,
    right: 0,
    fontSize: 16,
    transformOrigin: 'left center',
  },
  input: {
    paddingTop: 18,
    height: '100%',
    fontSize: 16,
    color: colors.ink,
  },
  tick: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  action: {
    minWidth: 40,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: 6,
    marginLeft: 4,
    flexWrap: 'wrap',
  },
  errorText: { fontSize: 14, color: colors.danger, flexShrink: 1 },
});
