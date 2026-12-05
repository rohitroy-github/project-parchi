/**
 * StatCard — DESIGN §6: label + display-size number. Used in pairs on Home.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, space, tabularNums, type } from '../theme';

type Props = {
  label: string;
  /** Already formatted, e.g. "₹4,250". */
  value: string;
};

/** Longer figures ("₹12,800", "₹1,25,000") step down so half-width cards never cut them off. */
const DISPLAY_MAX_CHARS = 6;

export function StatCard({ label, value }: Props) {
  const long = value.length > DISPLAY_MAX_CHARS;
  return (
    <View
      style={styles.card}
      accessible
      accessibilityLabel={`${label}: ${value}`}
    >
      <Text style={styles.label}>{label}</Text>
      <Text
        style={[styles.value, long ? styles.valueLong : null]}
        adjustsFontSizeToFit
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: colors.card,
    borderColor: colors.rule,
    borderWidth: 1,
    borderRadius: radius.card,
    paddingVertical: space.lg,
    paddingHorizontal: space.md,
    gap: space.xs,
  },
  label: { ...type.label, color: colors.inkSoft },
  value: { ...type.display, color: colors.ink, ...tabularNums },
  valueLong: { fontSize: type.title.fontSize },
});
