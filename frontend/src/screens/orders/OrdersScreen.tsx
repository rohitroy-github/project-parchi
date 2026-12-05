/**
 * Orders — every order sent to a supplier, newest first: order id, date,
 * supplier, how many items, total and status. Tap one to see what was in it.
 * Orders confirmed by voice ("Haan, bhej do") appear at the top straight away.
 */
import React from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/Icon';
import { PageHeader } from '../../components/PageHeader';
import { StatusPill } from '../../components/StatusPill';
import { formatDate, formatInr, formatTime } from '../../format';
import { getLanguage } from '../../i18n';
import { orderTotal, type ShopOrder } from '../../state/shop';
import {
  colors,
  radius,
  screenPadding,
  space,
  tabularNums,
  type,
} from '../../theme';

type Props = {
  orders: ShopOrder[];
  onOpenMenu(): void;
  onOpenOrder(id: string): void;
};

export function OrdersScreen({ orders, onOpenMenu, onOpenOrder }: Props) {
  const { t } = useTranslation();
  const lang = getLanguage();

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <PageHeader
        title={t('orders.title')}
        subtitle={t('orders.summary', { count: orders.length })}
        leading={{ kind: 'menu', onPress: onOpenMenu, label: t('menu.open') }}
      />
      <FlatList
        data={orders}
        keyExtractor={order => order.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.empty}>{t('orders.empty')}</Text>}
        renderItem={({ item: order }) => {
          const total = formatInr(orderTotal(order));
          const date = formatDate(order.date, lang);
          const lines = t('orders.lines', { count: order.lines.length });
          return (
            <Pressable
              onPress={() => onOpenOrder(order.id)}
              accessibilityRole="button"
              accessibilityLabel={`${order.id}, ${date}, ${order.supplier}, ${lines}, ${total}, ${t(
                `status.${order.status}`,
              )}`}
              accessibilityHint={t('orders.open', { id: order.id })}
              style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
              testID={`order-row-${order.id}`}
            >
              <View style={styles.iconTile}>
                <Icon name="orders" size={20} color={colors.highlight} />
              </View>
              <View style={styles.flex}>
                <View style={styles.topRow}>
                  <Text style={styles.id}>{order.id}</Text>
                  <Text style={styles.total}>{total}</Text>
                </View>
                <Text style={styles.supplier} numberOfLines={2}>
                  {order.supplier} · {lines}
                </Text>
                <Text style={styles.date}>
                  {date} · {formatTime(order.date)}
                </Text>
                <View style={styles.pillRow}>
                  <StatusPill kind={order.status} />
                </View>
              </View>
              <Icon name="chevron-right" size={20} color={colors.inkMuted} />
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  flex: { flex: 1, gap: 4 },
  list: { padding: screenPadding, paddingTop: space.lg, gap: space.md },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  cardPressed: { backgroundColor: colors.paper },
  iconTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  topRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.sm },
  id: { fontSize: 17, fontWeight: '700', letterSpacing: -0.2, color: colors.ink },
  total: { fontSize: 17, fontWeight: '700', color: colors.ink, ...tabularNums },
  date: { fontSize: 13.5, color: colors.inkMuted },
  pillRow: { flexDirection: 'row', marginTop: 4 },
  supplier: { fontSize: 15, fontWeight: '600', color: colors.inkSoft },
  empty: { ...type.body, color: colors.inkMuted, textAlign: 'center', marginTop: space.xxl },
});
