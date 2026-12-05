/**
 * AlertCard — DESIGN §5.2 / §6: one sentence, one action, optional "N aur" link.
 * Never stack several; the screen shows one card and links to the rest.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radius, space, touch, type } from '../theme';
import { BigButton } from './BigButton';
import { Icon } from './Icon';

type Props = {
  text: string;
  actionLabel: string;
  onAction: () => void;
  tone?: 'warning' | 'danger';
  /** How many other alerts there are; shows "N aur" when > 0. */
  moreCount?: number;
  onMore?: () => void;
};

const TONES = {
  warning: {
    bg: colors.warningBg,
    border: colors.warningBg,
    fg: colors.marigoldDeep,
  },
  danger: { bg: colors.card, border: colors.danger, fg: colors.danger },
} as const;

export function AlertCard({
  text,
  actionLabel,
  onAction,
  tone = 'warning',
  moreCount = 0,
  onMore,
}: Props) {
  const { t } = useTranslation();
  const c = TONES[tone];
  const more =
    moreCount > 0 && onMore ? t('home.moreAlerts', { n: moreCount }) : null;

  return (
    <View
      testID="alert-card"
      style={[styles.card, { backgroundColor: c.bg, borderColor: c.border }]}
    >
      <View style={styles.messageRow} accessible accessibilityRole="alert">
        <Icon name="warning" color={c.fg} />
        <Text
          style={[
            styles.text,
            tone === 'danger' ? styles.textDanger : { color: c.fg },
          ]}
        >
          {text}
        </Text>
      </View>
      <BigButton
        label={actionLabel}
        icon="local-shipping"
        variant="outline"
        onPress={onAction}
      />
      {more ? (
        <Pressable
          onPress={onMore}
          accessibilityRole="link"
          accessibilityLabel={more}
          style={styles.more}
        >
          <Text style={styles.moreText}>{more}</Text>
          <Icon name="chevron-right" color={colors.marigoldDeep} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 2,
    borderRadius: radius.card,
    padding: space.lg,
    gap: space.md,
  },
  messageRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  text: { ...type.body, fontWeight: '600', flex: 1 },
  textDanger: { color: colors.ink },
  more: {
    minHeight: touch.min,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: space.sm,
    // Keeps the 56 dp touch area but sits visually closer to the button.
    marginVertical: -space.sm,
  },
  moreText: {
    ...type.label,
    color: colors.marigoldDeep,
    textDecorationLine: 'underline',
  },
});
