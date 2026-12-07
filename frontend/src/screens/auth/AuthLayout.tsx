/**
 * Shared frame for Login / Sign up / Complete profile, after the gluestack
 * Sign in pattern: two soft blooms (navy and yellow) drift behind the brand mark, then a
 * big tight title and a muted subtitle, then the form. Sections fade up one
 * after another. Blooms stay still when the phone asks for reduced motion.
 */
import React, { useEffect, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import {
  ACCENT,
  accentShadow,
  colors,
  radius,
  screenPadding,
  space,
  tint,
  type,
} from '../../theme';
import { Icon } from '../../components/Icon';
import { config } from '../../config';

type Props = {
  title: string;
  /** Top-right slot, e.g. the language switch. */
  corner?: ReactNode;
  /** Friendly error above the form (already translated). */
  error?: string | null;
  /** Shown under the error, e.g. "Login karein" for an email already in use. */
  errorAction?: ReactNode;
  children: ReactNode;
};

/** A soft radial glow that drifts between two points. */
function Bloom({
  color,
  size,
  from,
  to,
  duration,
}: {
  color: string;
  size: number;
  from: [number, number];
  to: [number, number];
  duration: number;
}) {
  const reduceMotion = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    t.value = withRepeat(
      withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
  }, [duration, t, reduceMotion]);
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(t.value, [0, 1], [from[0], to[0]]) },
      { translateY: interpolate(t.value, [0, 1], [from[1], to[1]]) },
      { scale: interpolate(t.value, [0, 1], [1, 1.15]) },
    ],
  }));
  const id = `bloom-${color.replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.bloom, { width: size, height: size }, style]}
    >
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={color} stopOpacity={0.5} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width={size} height={size} fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
}

const enter = (i: number) =>
  FadeInDown.delay(80 + i * 60)
    .duration(500)
    .easing(Easing.out(Easing.cubic));

export function AuthLayout({
  title,
  corner,
  error,
  errorAction,
  children,
}: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View pointerEvents="none" style={styles.blooms}>
        <Bloom
          color={colors.accentLight}
          size={360}
          from={[-120, -140]}
          to={[-60, -90]}
          duration={7000}
        />
        <Bloom
          color={colors.highlight}
          size={320}
          from={[170, -120]}
          to={[120, -60]}
          duration={9000}
        />
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 },
        ]}
      >
        <Animated.View entering={enter(0)} style={styles.top}>
          <View style={styles.brandRow}>
            <View style={styles.brand}>
              <Icon
                name="mic"
                size={26}
                color={colors.highlight}
                strokeWidth={2.4}
              />
            </View>
            <View>
              <Text style={styles.brandName} accessibilityRole="header">
                {t('app.name')}
              </Text>
              <Text style={styles.tagline}>{t('app.tagline')}</Text>
            </View>
          </View>
          {corner}
        </Animated.View>

        <Animated.View entering={enter(1)}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
        </Animated.View>

        {config.USE_MOCK ? (
          <View style={styles.demoBox} testID="auth-demo-notice">
            <Icon name="error" size={18} color={colors.marigoldDeep} />
            <Text style={styles.demoText}>{t('auth.demoNotice')}</Text>
          </View>
        ) : null}

        {error ? (
          <Animated.View
            entering={FadeInDown.duration(200)}
            style={styles.errorBox}
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            testID="auth-error"
          >
            <View style={styles.errorRow}>
              <Icon name="error" size={20} color={colors.danger} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
            {errorAction}
          </Animated.View>
        ) : null}

        <Animated.View entering={enter(2)} style={styles.form}>
          {children}
        </Animated.View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  blooms: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 420,
    overflow: 'hidden',
  },
  bloom: { position: 'absolute' },
  content: { flexGrow: 1, paddingHorizontal: screenPadding, gap: space.xl },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  brandRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  brand: {
    width: 56,
    height: 56,
    borderRadius: 18,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.4)',
    ...accentShadow,
  },
  brandName: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.5,
    color: colors.ink,
  },
  tagline: { fontSize: 14, color: colors.inkSoft },
  title: { ...type.display, color: colors.ink, marginTop: space.sm },
  errorBox: {
    backgroundColor: tint(colors.danger, 0.07),
    borderColor: tint(colors.danger, 0.3),
    borderWidth: 1,
    borderRadius: radius.field,
    padding: space.lg,
    gap: space.md,
  },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  errorText: { ...type.body, color: colors.ink, flex: 1 },
  demoBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.wash,
    borderRadius: radius.field,
    padding: space.md,
  },
  demoText: { fontSize: 13, color: colors.ink, flex: 1 },
  form: { gap: 14 },
});
