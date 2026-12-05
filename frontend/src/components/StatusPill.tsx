/**
 * StatusPill — DESIGN §6: small rounded label with icon + word, never colour alone.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radius, space, type } from '../theme';
import { Icon, iconSize, type IconName } from './Icon';

export const STATUS_KINDS = [
  'sent',
  'delivered',
  'pending',
  'low',
  'paid',
] as const;
export type StatusKind = (typeof STATUS_KINDS)[number];

/** Colour + icon per status; shared with NotebookRow's status dot. */
export const STATUS_STYLE: Record<
  StatusKind,
  { fg: string; bg: string; icon: IconName }
> = {
  sent: { fg: colors.success, bg: colors.card, icon: 'check-circle' },
  delivered: { fg: colors.success, bg: colors.card, icon: 'done-all' },
  pending: { fg: colors.marigoldDeep, bg: colors.warningBg, icon: 'schedule' },
  low: { fg: colors.danger, bg: colors.card, icon: 'error' },
  paid: { fg: colors.success, bg: colors.card, icon: 'payments' },
};

type Props = {
  kind: StatusKind;
  /** Override the default word (e.g. "Maal aa gaya ✓"). */
  label?: string;
};

export function StatusPill({ kind, label }: Props) {
  const { t } = useTranslation();
  const s = STATUS_STYLE[kind];
  const text = label ?? t(`status.${kind}`);
  return (
    <View
      testID={`status-${kind}`}
      accessible
      accessibilityLabel={text}
      style={[styles.pill, { backgroundColor: s.bg, borderColor: s.fg }]}
    >
      <Icon name={s.icon} size={iconSize.small} color={s.fg} />
      <Text style={[styles.text, { color: s.fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    borderWidth: 1.5,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },
  text: { ...type.label },
});
