/**
 * NotebookRow — DESIGN §6: a ruled notebook line. Title left, big figure right,
 * optional status dot + word, optional small action. The row and its action are
 * separate buttons so screen readers can reach both.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radius, space, tabularNums, touch, type } from '../theme';
import { Icon, iconSize, type IconName } from './Icon';
import { STATUS_STYLE, type StatusKind } from './StatusPill';

type Props = {
  title: string;
  /** Already formatted: "6 packet", "₹650". */
  figure: string;
  subtitle?: string;
  status?: { kind: StatusKind; label?: string };
  action?: { label: string; onPress: () => void; icon?: IconName };
  onPress?: () => void;
  testID?: string;
};

export function NotebookRow({
  title,
  figure,
  subtitle,
  status,
  action,
  onPress,
  testID = 'notebook-row',
}: Props) {
  const { t } = useTranslation();
  const statusText = status
    ? status.label ?? t(`status.${status.kind}`)
    : undefined;
  const a11yLabel = [title, figure, subtitle, statusText]
    .filter(Boolean)
    .join(', ');

  const body = (
    <>
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        {status ? (
          <View style={styles.statusRow}>
            <View
              testID="status-dot"
              style={[
                styles.dot,
                { backgroundColor: STATUS_STYLE[status.kind].fg },
              ]}
            />
            <Text
              style={[
                styles.statusText,
                { color: STATUS_STYLE[status.kind].fg },
              ]}
            >
              {statusText}
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.figure}>{figure}</Text>
    </>
  );

  return (
    <View testID={testID} style={styles.row}>
      {onPress ? (
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={a11yLabel}
          style={({ pressed }) => [
            styles.main,
            pressed ? styles.pressed : null,
          ]}
        >
          {body}
        </Pressable>
      ) : (
        <View style={styles.main} accessible accessibilityLabel={a11yLabel}>
          {body}
        </View>
      )}
      {action ? (
        <Pressable
          onPress={action.onPress}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          style={({ pressed }) => [
            styles.action,
            pressed ? styles.pressed : null,
          ]}
        >
          {action.icon ? (
            <Icon name={action.icon} size={iconSize.small} color={colors.ink} />
          ) : null}
          <Text style={styles.actionText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderBottomColor: colors.rule,
    borderBottomWidth: 1,
  },
  main: {
    flex: 1,
    minHeight: touch.min,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
  },
  text: { flex: 1, gap: 2 },
  title: { ...type.heading, color: colors.ink },
  subtitle: { ...type.caption, color: colors.inkSoft },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  dot: { width: 10, height: 10, borderRadius: 5 },
  statusText: { ...type.label },
  figure: {
    ...type.heading,
    fontWeight: '700',
    color: colors.ink,
    ...tabularNums,
  },
  action: {
    minHeight: touch.min,
    minWidth: touch.min,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: radius.pill,
  },
  actionText: { ...type.label, color: colors.ink },
  pressed: { opacity: 0.7 },
});
