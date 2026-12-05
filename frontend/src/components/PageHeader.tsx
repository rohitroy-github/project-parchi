/**
 * Top bar for the inner pages: menu (☰) or back (←) on the left, a title and
 * an optional subtitle, and an optional action on the right. Same height and
 * hairline as the voice home header.
 */
import React, { type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, space } from '../theme';
import { Icon } from './Icon';

type Props = {
  title: string;
  subtitle?: string;
  /** ☰ opens the menu; ← goes back. */
  leading: { kind: 'menu' | 'back'; onPress(): void; label: string };
  trailing?: ReactNode;
};

export function PageHeader({ title, subtitle, leading, trailing }: Props) {
  return (
    <View style={styles.header}>
      <Pressable
        onPress={leading.onPress}
        accessibilityRole="button"
        accessibilityLabel={leading.label}
        style={styles.iconButton}
        hitSlop={4}
        testID={leading.kind === 'menu' ? 'open-menu' : 'go-back'}
      >
        <Icon
          name={leading.kind === 'menu' ? 'menu' : 'arrow-left'}
          size={24}
          color={colors.ink}
        />
      </Pressable>
      <View style={styles.titles}>
        <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titles: { flex: 1 },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.4,
    color: colors.ink,
  },
  subtitle: { fontSize: 13.5, fontWeight: '500', color: colors.inkMuted },
});
