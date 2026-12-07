/**
 * NoteCard — what a photographed handwritten list (parchi) says, matched to the
 * shop's stock, with the two things to do next: add it to stock, or order it at
 * the best price. Same card look as ConfirmCard. Nothing changes until a button
 * is tapped. "Add to stock" calls the backend directly (each list goes in once);
 * the card then closes and what was added shows as a reply in the conversation
 * (stockedMessage). "Order" asks the voice agent.
 */
import React from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  NoteItem,
  NoteStockedItem,
  NoteStockResponse,
} from '../api/protocol';
import { formatQty } from '../format';
import { colors, radius, space, tabularNums } from '../theme';
import { BigButton } from './BigButton';
import { Icon } from './Icon';

export type NoteState =
  | { status: 'reading'; uri: string }
  | {
      status: 'ready';
      uri: string;
      noteId: string;
      items: NoteItem[];
      /** Adding to stock is in progress. */
      adding?: boolean;
      /** The last "Add to stock" failed; the buttons stay so it can be retried. */
      addFailed?: boolean;
    }
  | { status: 'error'; uri: string };

type Props = {
  note: NoteState;
  onRestock: () => void;
  onOrder: () => void;
  onClose: () => void;
};

/** Stocked by the shop, with an amount the backend could convert to its unit. */
export const isStockable = (item: NoteItem): boolean =>
  item.sku_id !== null && item.sku_qty !== null && item.sku_qty > 0;

/** The amount to act on: in the shop's own unit when the backend could convert it. */
function packQty(item: NoteItem): string | null {
  if (item.sku_name && item.sku_qty !== null && item.sku_unit) {
    return formatQty(item.sku_qty, item.sku_unit);
  }
  return item.qty > 0 ? formatQty(item.qty, item.unit) : null;
}

/**
 * "2 packet Aashirvaad Atta 5 kg, 5 kg Sugar / Cheeni, 100 kg maida" — what the
 * buttons ask the agent to act on. Stocked items use the shop's name and unit,
 * so "10 kg atta" is never read as 10 packets of 5 kg.
 */
export function noteList(items: NoteItem[]): string {
  return items
    .map(i => {
      const name = i.sku_name && i.sku_qty !== null ? i.sku_name : i.item;
      const qty = packQty(i);
      return qty ? `${qty} ${name}` : name;
    })
    .join(', ');
}

/**
 * One row per stocked item. A list can name the same item twice ("haldi 600 g"
 * and "haldi powder 1 kg"); the backend adds each line in turn and returns a
 * row per line, so add up what was added and keep the last line's stock, which
 * is the stock after both.
 */
export function mergeStocked(items: NoteStockedItem[]): NoteStockedItem[] {
  const bySku = new Map<string, NoteStockedItem>();
  for (const item of items) {
    const seen = bySku.get(item.sku_id);
    bySku.set(
      item.sku_id,
      seen ? { ...item, qty_delta: seen.qty_delta + item.qty_delta } : item,
    );
  }
  return [...bySku.values()];
}

/**
 * The conversation reply after "Add to stock":
 *   Stock mein jud gaya ✓
 *   • Haldi Powder 100 g: +16 packet (ab 31 packet)
 *   Nahi joda (dukaan mein nahi rakhte): kaju
 */
export function stockedMessage(
  result: NoteStockResponse,
  t: TFunction,
): string {
  if (result.already_added) return t('note.alreadyAdded');
  const lines = mergeStocked(result.items).map(item =>
    t('note.addedLine', {
      name: item.name,
      qty: formatQty(item.qty_delta, item.unit),
      stock: formatQty(item.current_qty, item.unit),
    }),
  );
  if (result.skipped.length > 0) {
    lines.push(t('note.skipped', { list: result.skipped.join(', ') }));
  }
  return [t('note.stocked'), ...lines].join('\n');
}

export function NoteCard({ note, onRestock, onOrder, onClose }: Props) {
  const { t } = useTranslation();
  const items = note.status === 'ready' ? note.items : [];
  const adding = note.status === 'ready' && note.adding === true;
  const summary =
    note.status === 'reading'
      ? t('note.reading')
      : note.status === 'error'
      ? t('note.error')
      : items.length === 0
      ? t('note.empty')
      : t('orders.lines', { count: items.length });

  return (
    <View style={styles.card} testID="note-card">
      <View style={styles.head}>
        <Image
          source={{ uri: note.uri }}
          style={styles.thumb}
          accessibilityIgnoresInvertColors
        />
        <View style={styles.flex}>
          <Text style={styles.eyebrow} accessibilityRole="header">
            {t('note.title')}
          </Text>
          <View style={styles.summaryRow}>
            {note.status === 'reading' ? (
              <ActivityIndicator size="small" color={colors.marigoldDeep} />
            ) : null}
            <Text
              style={[
                styles.summary,
                note.status === 'error' ||
                (note.status === 'ready' && items.length === 0)
                  ? styles.summaryMuted
                  : null,
              ]}
              accessibilityLiveRegion="polite"
              testID="note-summary"
            >
              {summary}
            </Text>
          </View>
        </View>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={styles.close}
          hitSlop={8}
          testID="note-close"
        >
          <Icon name="close" size={20} color={colors.inkMuted} />
        </Pressable>
      </View>

      {items.map((item, i) => {
        const matched = item.sku_id !== null;
        const written = item.qty > 0 ? formatQty(item.qty, item.unit) : null;
        const pack = packQty(item);
        // e.g. "= 2 packet" under "10 kg" when the shop sells it by the packet.
        const converted =
          matched && pack && item.sku_qty !== item.qty ? pack : null;
        return (
          <View
            key={`${item.item}-${i}`}
            style={styles.itemRow}
            testID={`note-item-${i}`}
          >
            <View style={styles.qty}>
              <Text style={styles.qtyText} numberOfLines={1}>
                {written ?? '—'}
              </Text>
            </View>
            <View style={styles.flex}>
              <Text style={styles.itemName} numberOfLines={2}>
                {item.sku_name ?? item.item}
              </Text>
              <Text
                style={[styles.stock, matched ? null : styles.stockMissing]}
                numberOfLines={1}
              >
                {converted ? `= ${converted} · ` : ''}
                {matched
                  ? t('note.inStock', {
                      qty: formatQty(
                        item.current_qty ?? 0,
                        item.sku_unit ?? '',
                      ),
                    })
                  : t('note.notInStock')}
              </Text>
            </View>
          </View>
        );
      })}

      {note.status === 'ready' && note.addFailed ? (
        <Text style={styles.failed} accessibilityLiveRegion="polite">
          {t('note.addFailed')}
        </Text>
      ) : null}

      {items.length > 0 ? (
        <View style={styles.actions}>
          {items.some(isStockable) ? (
            <BigButton
              label={t('note.restock')}
              icon="plus"
              onPress={onRestock}
              loading={adding}
              testID="note-restock"
            />
          ) : null}
          <BigButton
            label={t('note.order')}
            icon="local-shipping"
            variant="outline"
            onPress={onOrder}
            disabled={adding}
            testID="note-order"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: radius.card,
    padding: space.lg,
    gap: space.md,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 2,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  thumb: {
    width: 52,
    height: 52,
    borderRadius: 12,
    backgroundColor: colors.paper,
  },
  eyebrow: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.inkMuted,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginTop: 2,
  },
  summary: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '700',
    color: colors.ink,
  },
  summaryMuted: { fontSize: 15, fontWeight: '600', color: colors.inkSoft },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.paper,
    borderRadius: 14,
    padding: space.sm,
    paddingRight: space.md,
  },
  qty: {
    minWidth: 64,
    height: 36,
    borderRadius: 10,
    paddingHorizontal: space.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.rule,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.ink,
    ...tabularNums,
  },
  itemName: {
    fontSize: 15.5,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  stock: { marginTop: 1, fontSize: 13, color: colors.inkMuted },
  stockMissing: { color: colors.marigoldDeep, fontWeight: '600' },
  failed: { fontSize: 13.5, fontWeight: '600', color: colors.danger },
  actions: { gap: space.sm, marginTop: space.xs },
});
