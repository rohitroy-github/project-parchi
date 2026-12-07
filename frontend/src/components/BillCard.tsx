/**
 * BillCard — a photographed supplier bill while it is read, or if it couldn't
 * be. The backend reads the bill with Gemini and adds every line it can match
 * to the shop's stock at once (POST /bills/scan); the card then closes and
 * billMessage says what was added, as a reply in the conversation.
 * Same card look as NoteCard.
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
import type { BillScanResponse } from '../api/protocol';
import { formatInr, formatQty } from '../format';
import { colors, radius, space } from '../theme';
import { Icon } from './Icon';

export type BillState =
  | { status: 'reading'; uri: string }
  | { status: 'error'; uri: string };

type Props = {
  bill: BillState;
  onClose: () => void;
};

/**
 * The conversation reply after a bill is scanned:
 *   Gupta Traders ka maal stock mein juda ✓
 *   • Sugar / Cheeni: +10 kg, ₹42 per unit
 *   Bill total: ₹1,160
 *   Nahi juda (yahan nahi rakhte): Haldiram Bhujia
 */
export function billMessage(result: BillScanResponse, t: TFunction): string {
  const { items, supplier_name, total_inr } = result.invoice;
  const lines =
    items.length === 0
      ? [t('bill.nothingAdded')]
      : [
          t('bill.added', { supplier: supplier_name }),
          ...items.map(item => {
            const qty = formatQty(item.qty, item.unit);
            const price = t('bill.price', {
              price: formatInr(item.unit_price_inr),
            });
            return `• ${item.sku_name}: +${qty}, ${price}`;
          }),
          `${t('bill.total')}: ${formatInr(total_inr)}`,
        ];
  if (result.unmatched_items.length > 0) {
    lines.push(
      t('bill.unmatched', { list: result.unmatched_items.join(', ') }),
    );
  }
  return lines.join('\n');
}

export function BillCard({ bill, onClose }: Props) {
  const { t } = useTranslation();
  const summary =
    bill.status === 'reading' ? t('bill.reading') : t('bill.error');

  return (
    <View style={styles.card} testID="bill-card">
      <View style={styles.head}>
        <Image
          source={{ uri: bill.uri }}
          style={styles.thumb}
          accessibilityIgnoresInvertColors
        />
        <View style={styles.flex}>
          <Text style={styles.eyebrow} accessibilityRole="header">
            {t('bill.title')}
          </Text>
          <View style={styles.summaryRow}>
            {bill.status === 'reading' ? (
              <ActivityIndicator size="small" color={colors.marigoldDeep} />
            ) : null}
            <Text
              style={[
                styles.summary,
                bill.status === 'error' ? styles.summaryMuted : null,
              ]}
              accessibilityLiveRegion="polite"
              testID="bill-summary"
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
          testID="bill-close"
        >
          <Icon name="close" size={20} color={colors.inkMuted} />
        </Pressable>
      </View>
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
});
