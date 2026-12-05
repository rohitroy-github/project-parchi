/**
 * One order: status, supplier, date, then what was ordered as a table
 * (Cheez · Matra · Rakam, with the rate under each item) and the total.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { PageHeader } from '../../components/PageHeader';
import { StatusPill } from '../../components/StatusPill';
import { formatDate, formatInr, formatQty, formatTime } from '../../format';
import { getLanguage } from '../../i18n';
import { orderTotal, type ShopOrder } from '../../state/shop';
import {
  colors,
  radius,
  screenPadding,
  space,
  tabularNums,
} from '../../theme';

type Props = {
  order: ShopOrder;
  onBack(): void;
};

export function OrderDetailScreen({ order, onBack }: Props) {
  const { t } = useTranslation();
  const lang = getLanguage();
  const date = formatDate(order.date, lang);
  const time = formatTime(order.date);

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <PageHeader
        title={t('orders.detail', { id: order.id })}
        subtitle={`${date} · ${time}`}
        leading={{ kind: 'back', onPress: onBack, label: t('orders.back') }}
      />
      <ScrollView contentContainerStyle={styles.content} testID="order-detail">
        <View style={styles.card}>
          <View style={styles.supplierRow}>
            <View style={styles.supplierTile}>
              <Icon name="storefront" size={22} color={colors.marigoldDeep} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.label}>{t('orders.supplier')}</Text>
              <Text style={styles.supplier}>{order.supplier}</Text>
              <Text style={styles.muted}>{t('orders.via', { channel: order.channel })}</Text>
            </View>
          </View>
          <View style={styles.rule} />
          <View style={styles.metaRow}>
            <View style={styles.flex}>
              <Text style={styles.label}>{t('orders.date')}</Text>
              <Text style={styles.meta}>{date}</Text>
              <Text style={styles.muted}>{time}</Text>
            </View>
            <StatusPill kind={order.status} />
          </View>
        </View>

        <View style={styles.table}>
          <View style={styles.headRow}>
            <Text style={[styles.headCell, styles.colItem]}>{t('orders.colItem')}</Text>
            <Text style={[styles.headCell, styles.colQty, styles.right]}>{t('orders.colQty')}</Text>
            <Text style={[styles.headCell, styles.colAmount, styles.right]}>
              {t('orders.colAmount')}
            </Text>
          </View>
          {order.lines.map((line, i) => (
            <View
              key={`${line.name}-${i}`}
              style={styles.row}
              accessible
              accessibilityLabel={`${line.name}, ${formatQty(line.qty, line.unit)}, ${formatInr(
                line.qty * line.rate,
              )}`}
              testID={`order-line-${i}`}
            >
              <View style={styles.colItem}>
                <Text style={styles.item}>{line.name}</Text>
                <Text style={styles.rate}>
                  {t('orders.perUnit', { price: formatInr(line.rate), unit: line.unit })}
                </Text>
              </View>
              <Text style={[styles.qty, styles.colQty, styles.right]}>
                {formatQty(line.qty, line.unit)}
              </Text>
              <Text style={[styles.amount, styles.colAmount, styles.right]}>
                {formatInr(line.qty * line.rate)}
              </Text>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{t('orders.total')}</Text>
            <Text style={styles.totalValue} testID="order-total">
              {formatInr(orderTotal(order))}
            </Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  flex: { flex: 1 },
  content: { padding: screenPadding, paddingTop: space.lg, gap: space.lg },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: space.lg,
    gap: space.lg,
  },
  supplierRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  supplierTile: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: colors.wash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { fontSize: 12.5, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', color: colors.inkMuted },
  supplier: { fontSize: 19, fontWeight: '700', letterSpacing: -0.3, color: colors.ink, marginTop: 2 },
  muted: { fontSize: 14, color: colors.inkMuted },
  rule: { height: 1, backgroundColor: colors.rule },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  meta: { fontSize: 16, fontWeight: '600', color: colors.ink, marginTop: 2 },
  table: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'hidden',
  },
  headRow: {
    flexDirection: 'row',
    gap: space.sm,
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
  colItem: { flex: 1 },
  colQty: { width: 76 },
  colAmount: { width: 84 },
  right: { textAlign: 'right' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    minHeight: 64,
  },
  item: { fontSize: 16, fontWeight: '600', color: colors.ink },
  rate: { fontSize: 13, color: colors.inkMuted, marginTop: 2, ...tabularNums },
  qty: { fontSize: 16, fontWeight: '700', color: colors.ink, ...tabularNums },
  amount: { fontSize: 16, color: colors.inkSoft, ...tabularNums },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.lg,
  },
  totalLabel: { fontSize: 17, fontWeight: '600', color: colors.inkSoft },
  totalValue: { fontSize: 28, fontWeight: '700', letterSpacing: -0.6, color: colors.ink, ...tabularNums },
});
