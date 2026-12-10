/**
 * ConfirmCard — SPEC §5.4 in card form: nothing is sent until the shopkeeper
 * says or taps "Haan". Styled after the gluestack Order success pattern: a white
 * 22 dp card with a hairline border, a supplier row with an icon tile, item rows
 * with a quantity badge, summary rows, and a green success mark once sent.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { ZoomIn } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import type {
  ConfirmedOrder,
  OrderDraft,
  PreferredChannel,
} from '../api/protocol';
import { formatInr, formatQty } from '../format';
import { colors, radius, space, tabularNums } from '../theme';
import { BigButton } from './BigButton';
import { Icon } from './Icon';
import { StatusPill } from './StatusPill';

const CHANNELS: readonly PreferredChannel[] = ['whatsapp', 'call', 'gmail'];
const asChannel = (c: string): PreferredChannel =>
  (CHANNELS as readonly string[]).includes(c)
    ? (c as PreferredChannel)
    : 'call';

type Props =
  | {
      kind: 'draft';
      draft: OrderDraft;
      busy: boolean;
      error?: string | null;
      onYes: () => void;
      onNo: () => void;
    }
  | { kind: 'sent'; orders: ConfirmedOrder[]; onClose: () => void };

export function ConfirmCard(props: Props) {
  const { t } = useTranslation();

  if (props.kind === 'sent') {
    return (
      <View
        style={[styles.card, styles.sentCard]}
        testID="sent-card"
        accessible
        accessibilityRole="alert"
      >
        <Animated.View
          entering={ZoomIn.duration(200)}
          style={styles.successHalo}
        >
          <View style={styles.successDisc}>
            <Icon
              name="check"
              size={30}
              color={colors.onAccent}
              strokeWidth={3}
            />
          </View>
        </Animated.View>
        <Text style={styles.sentTitle}>{t('confirm.sent')}</Text>
        {props.orders.map(o => (
          <View key={o.order_id} style={styles.sentRow}>
            <Text style={styles.sentBody}>
              {t('confirm.sentTo', {
                supplier: o.supplier_name,
                channel: t(`channel.${asChannel(o.dispatch_channel)}`),
              })}
            </Text>
            <StatusPill kind="sent" />
          </View>
        ))}
        <BigButton
          label={t('common.close')}
          variant="outline"
          onPress={props.onClose}
        />
      </View>
    );
  }

  const { draft, busy, error, onYes, onNo } = props;
  return (
    <View style={styles.card} testID="confirm-card">
      <Text style={styles.eyebrow} accessibilityRole="header">
        {t('confirm.orderTitle')}
      </Text>
      {draft.orders.map(group => (
        <View key={group.supplier_id} style={styles.group}>
          <View style={styles.supplierRow}>
            <View style={styles.tile}>
              <Icon name="storefront" size={20} color={colors.marigoldDeep} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.supplier}>{group.supplier_name}</Text>
              <Text style={styles.sub}>
                {t(`channel.${group.channel}`)} · {group.delivery_eta_text}
              </Text>
            </View>
          </View>
          {group.items.map(item => (
            <View key={item.sku_id} style={styles.itemRow}>
              <View style={styles.qty}>
                <Text style={styles.qtyText}>
                  {formatQty(item.qty, item.unit)}
                </Text>
              </View>
              <View style={styles.flex}>
                <Text style={styles.itemName}>{item.sku_name}</Text>
                <Text
                  style={styles.rate}
                  testID={`confirm-rate-${item.sku_id}`}
                >
                  {t('confirm.rate', {
                    price: formatInr(item.unit_price_inr),
                    unit: item.unit,
                  })}
                  {item.last_price_inr > item.unit_price_inr
                    ? ` · ${t('confirm.wasRate', {
                        price: formatInr(item.last_price_inr),
                      })}`
                    : ''}
                </Text>
              </View>
              <Text style={styles.figure}>
                {formatInr(item.line_total_inr)}
              </Text>
            </View>
          ))}
        </View>
      ))}
      <View style={styles.rule} />
      <View style={styles.totalRow}>
        <Text style={styles.totalLabel}>{t('confirm.total')}</Text>
        <Text style={styles.total} testID="confirm-total">
          {formatInr(draft.total_inr)}
        </Text>
      </View>
      {/* The backend picks each item's lowest supplier quote: say so. */}
      <View style={styles.cheapest} testID="confirm-cheapest">
        <Icon name="check" size={15} color={colors.marigoldDeep} />
        <Text style={styles.cheapestText}>{t('confirm.cheapest')}</Text>
      </View>
      {draft.total_savings_inr > 0 ? (
        <View style={styles.savings}>
          <Icon name="check-circle" size={16} color={colors.successText} />
          <Text style={styles.savingsText}>
            {t('confirm.saved', { amount: formatInr(draft.total_savings_inr) })}
          </Text>
        </View>
      ) : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <BigButton
          label={t('confirm.yes')}
          icon="check"
          onPress={onYes}
          loading={busy}
        />
        <BigButton
          label={t('confirm.no')}
          icon="close"
          variant="outline"
          onPress={onNo}
          disabled={busy}
        />
      </View>
    </View>
  );
}

const DISC = 60;

const styles = StyleSheet.create({
  flex: { flex: 1 },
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
  eyebrow: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.inkMuted,
  },
  group: { gap: space.md },
  supplierRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  tile: {
    width: 42,
    height: 42,
    borderRadius: 13,
    backgroundColor: colors.wash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  supplier: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: colors.ink,
  },
  sub: { marginTop: 2, fontSize: 13.5, color: colors.inkMuted },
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
    minWidth: 54,
    height: 34,
    borderRadius: 10,
    paddingHorizontal: space.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.rule,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: colors.ink,
    ...tabularNums,
  },
  itemName: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  rate: { marginTop: 1, fontSize: 12.5, color: colors.inkMuted },
  cheapest: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cheapestText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.marigoldDeep,
  },
  figure: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.ink,
    ...tabularNums,
  },
  rule: { height: 1, backgroundColor: colors.rule },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  totalLabel: { fontSize: 16, fontWeight: '600', color: colors.inkSoft },
  total: {
    fontSize: 27,
    fontWeight: '700',
    letterSpacing: -0.7,
    color: colors.ink,
    ...tabularNums,
  },
  savings: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.successWash,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  savingsText: { fontSize: 14, fontWeight: '700', color: colors.successText },
  error: { fontSize: 15, color: colors.danger },
  actions: { gap: space.sm, marginTop: space.xs },

  // Sent
  sentCard: { alignItems: 'center', paddingTop: space.xl },
  successHalo: {
    width: DISC + 28,
    height: DISC + 28,
    borderRadius: (DISC + 28) / 2,
    backgroundColor: colors.successWash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successDisc: {
    width: DISC,
    height: DISC,
    borderRadius: DISC / 2,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sentTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.5,
    color: colors.ink,
    textAlign: 'center',
  },
  sentRow: { alignItems: 'center', gap: space.sm, alignSelf: 'stretch' },
  sentBody: {
    fontSize: 15.5,
    lineHeight: 21,
    color: colors.inkSoft,
    textAlign: 'center',
  },
});
