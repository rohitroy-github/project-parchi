/**
 * Inventory (Maal) — the shop's stock as a list sized for phones: the name on
 * the left (wraps, never squeezed), the quantity with its unit underneath on the
 * right. Tap a row to change it; "Naya item jodo" adds one.
 * Items at or below their low mark carry a "Kam hai" badge and are counted
 * in the summary at the top.
 */
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { BigButton } from '../../components/BigButton';
import { Icon } from '../../components/Icon';
import { PageHeader } from '../../components/PageHeader';
import { formatQty } from '../../format';
import { useShop } from '../../state/ShopProvider';
import { isLow, type InventoryItem } from '../../state/shop';
import {
  colors,
  radius,
  screenPadding,
  space,
  tabularNums,
  type,
} from '../../theme';
import { ItemEditorSheet, type ItemValues } from './ItemEditorSheet';

type Props = {
  onOpenMenu(): void;
};

type Editor = { open: boolean; item: InventoryItem | null; key: number };

export function InventoryScreen({ onOpenMenu }: Props) {
  const { t } = useTranslation();
  const { inventory, addItem, updateItem, removeItem } = useShop();
  const [editor, setEditor] = useState<Editor>({ open: false, item: null, key: 0 });

  // A new key each time, so the sheet starts from the chosen item's values.
  const openEditor = (item: InventoryItem | null) =>
    setEditor(e => ({ open: true, item, key: e.key + 1 }));
  const closeEditor = () => setEditor(e => ({ ...e, open: false }));

  const save = (values: ItemValues) => {
    if (editor.item) {
      updateItem(editor.item.id, values);
    } else {
      addItem({ ...values, lowAt: 0 });
    }
    closeEditor();
  };
  const remove = (id: string) => {
    removeItem(id);
    closeEditor();
  };

  const lowCount = inventory.filter(isLow).length;
  const unitLabel = (unit: InventoryItem['unit']) => t(`inventory.units.${unit}`);

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <PageHeader
        title={t('inventory.title')}
        leading={{ kind: 'menu', onPress: onOpenMenu, label: t('menu.open') }}
      />

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.stats}>
          <View style={styles.stat}>
            <View style={styles.statIcon}>
              <Icon name="package" size={18} color={colors.highlight} />
            </View>
            <Text style={styles.statText}>
              {t('inventory.summary', { count: inventory.length })}
            </Text>
          </View>
          {lowCount > 0 ? (
            <View style={[styles.stat, styles.statLow]}>
              <Icon name="warning" size={18} color={colors.danger} />
              <Text style={[styles.statText, styles.statLowText]}>
                {t('inventory.lowCount', { count: lowCount })}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.table} testID="inventory-table">
          <View style={styles.headRow} accessibilityRole="header">
            <Text style={[styles.headCell, styles.colName]} numberOfLines={1}>
              {t('inventory.colName')}
            </Text>
            <Text style={[styles.headCell, styles.right]} numberOfLines={1}>
              {t('inventory.colQty')}
            </Text>
            <View style={styles.colEdit} />
          </View>

          {inventory.length === 0 ? (
            <Text style={styles.empty}>{t('inventory.empty')}</Text>
          ) : null}

          {inventory.map((item, i) => {
            const low = isLow(item);
            const qtyText = formatQty(item.qty, unitLabel(item.unit));
            return (
              <Animated.View
                key={item.id}
                entering={FadeIn.duration(200)}
                layout={LinearTransition.duration(200)}
              >
                <Pressable
                  onPress={() => openEditor(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.name}, ${qtyText}${
                    low ? `, ${t('status.low')}` : ''
                  }`}
                  accessibilityHint={t('inventory.edit', { name: item.name })}
                  style={({ pressed }) => [
                    styles.row,
                    i === inventory.length - 1 ? styles.rowLast : null,
                    pressed ? styles.rowPressed : null,
                  ]}
                  testID={`inventory-row-${item.id}`}
                >
                  <View style={styles.colName}>
                    <Text style={styles.name} numberOfLines={3}>
                      {item.name}
                    </Text>
                    {low ? (
                      <View style={styles.lowBadge}>
                        <View style={styles.lowDot} />
                        <Text style={styles.lowText}>{t('status.low')}</Text>
                      </View>
                    ) : null}
                  </View>
                  <View style={styles.colQty}>
                    <Text
                      style={[styles.qty, low ? styles.qtyLow : null]}
                      numberOfLines={1}
                      testID={`inventory-qty-${item.id}`}
                    >
                      {formatQty(item.qty, '').trim()}
                    </Text>
                    <Text style={styles.unit} numberOfLines={1}>
                      {unitLabel(item.unit)}
                    </Text>
                  </View>
                  <View style={styles.colEdit}>
                    <Icon name="pencil" size={16} color={colors.inkMuted} />
                  </View>
                </Pressable>
              </Animated.View>
            );
          })}
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <BigButton
          label={t('inventory.add')}
          icon="plus"
          onPress={() => openEditor(null)}
          testID="inventory-add"
        />
      </View>

      <ItemEditorSheet
        key={editor.key}
        visible={editor.open}
        item={editor.item}
        onClose={closeEditor}
        onSave={save}
        onDelete={remove}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  content: { padding: screenPadding, paddingTop: space.lg, gap: space.lg },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  stat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingLeft: space.sm,
    paddingRight: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  statIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statText: { fontSize: 14.5, fontWeight: '700', color: colors.ink },
  statLow: { backgroundColor: colors.warningBg, borderColor: 'transparent', paddingLeft: space.md },
  statLowText: { color: colors.marigoldDeep },
  table: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'hidden',
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: colors.bubble,
  },
  headCell: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.inkSoft,
  },
  colName: { flex: 1, minWidth: 0, gap: 4 },
  colQty: { minWidth: 56, maxWidth: '40%', alignItems: 'flex-end' },
  colEdit: { width: 18, alignItems: 'flex-end' },
  right: { textAlign: 'right' },
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  rowLast: { borderBottomWidth: 0 },
  rowPressed: { backgroundColor: colors.paper },
  name: { fontSize: 16, fontWeight: '600', color: colors.ink },
  qty: { fontSize: 18, fontWeight: '700', color: colors.ink, ...tabularNums },
  qtyLow: { color: colors.marigoldDeep },
  unit: { fontSize: 13, color: colors.inkMuted },
  lowBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: colors.warningBg,
  },
  lowDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.danger },
  lowText: { fontSize: 12, fontWeight: '700', color: colors.marigoldDeep },
  empty: { ...type.body, color: colors.inkMuted, padding: space.lg },
  footer: {
    paddingHorizontal: screenPadding,
    paddingTop: space.sm,
    paddingBottom: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.rule,
    backgroundColor: colors.paper,
  },
});
