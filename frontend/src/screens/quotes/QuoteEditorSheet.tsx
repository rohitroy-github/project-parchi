/**
 * Create or change a surplus offer for nearby shops: the item, how much is on
 * offer, your price per unit and (to show you're cheaper) what suppliers
 * charge. A dictated offer opens here filled in, to check before saving.
 */
import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { BigButton } from '../../components/BigButton';
import { Icon } from '../../components/Icon';
import { TextField } from '../../components/TextField';
import { formatInr, formatQty } from '../../format';
import type { SKU } from '../../api/protocol';
import {
  missingFields,
  QuotesRejected,
  quoteValue,
  savingPerUnit,
  type QuoteDraft,
} from '../../state/quotes';
import type { TFunction } from 'i18next';
import {
  ACCENT,
  colors,
  overlay,
  radius,
  screenPadding,
  space,
  tabularNums,
  type,
} from '../../theme';

export const OFFER_UNITS = [
  'kg',
  'g',
  'L',
  'ml',
  'packet',
  'piece',
  'dozen',
  'bori',
] as const;

/** What to tell the shopkeeper when a save or status change fails. */
export function quoteErrorMessage(t: TFunction, error: unknown): string {
  if (error instanceof QuotesRejected) {
    switch (error.reason) {
      case 'not_in_stock':
        return t('quotes.notInStock');
      case 'wrong_unit':
        return t('quotes.wrongUnit', { unit: error.hint ?? '' });
      case 'not_enough_stock':
        return error.hint
          ? t('quotes.notEnoughStock', { qty: error.hint })
          : t('quotes.notEnoughStockPlain');
      default:
        return t('quotes.rejected');
    }
  }
  return t('quotes.saveFailed');
}

const asText = (n: number | null) => (n && n > 0 ? String(n) : '');
const num = (text: string) => {
  const n = Number(text.trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

type Props = {
  visible: boolean;
  /** Filled in from a saved offer or from voice. */
  draft: QuoteDraft;
  onClose(): void;
  /** Resolves when saved (the sheet then closes); a rejection shows an error. */
  onSave(draft: QuoteDraft): Promise<void> | void;
  onDelete?(id: string): Promise<void> | void;
  /** The shop's stock item for an item name, if it has one. */
  stockFor?: (item: string) => SKU | null;
};

export function QuoteEditorSheet({
  visible,
  draft,
  onClose,
  onSave,
  onDelete,
  stockFor,
}: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [item, setItem] = useState(draft.item);
  const [qty, setQty] = useState(asText(draft.qty));
  const [unit, setUnit] = useState(draft.unit || 'kg');
  const [price, setPrice] = useState(asText(draft.price));
  const [supplier, setSupplier] = useState(asText(draft.supplier_price));
  const [note, setNote] = useState(draft.note);
  const [error, setError] = useState<string | null>(null);
  /** Waiting for the server: the buttons are busy so nothing is sent twice. */
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const editing = Boolean(draft.id);

  // Offers come out of stock: the server wants the stock item and its unit.
  const sku = stockFor && item.trim() ? stockFor(item) : null;
  const unitMismatch = Boolean(sku && sku.unit !== unit);

  const current: QuoteDraft = {
    id: draft.id,
    sku_id: sku ? sku.sku_id : null,
    item: item.trim(),
    qty: num(qty),
    unit,
    price: num(price),
    supplier_price: num(supplier) || null,
    note: note.trim(),
  };
  const saving = savingPerUnit(current.price, current.supplier_price);

  const save = () => {
    const missing = missingFields(current);
    if (missing.length > 0) {
      setError(t(`quotes.need.${missing[0]}`));
      return;
    }
    if (sku && unitMismatch) {
      setError(t('quotes.wrongUnit', { unit: sku.unit }));
      return;
    }
    void run('save', () => onSave(current));
  };

  const run = async (what: 'save' | 'delete', action: () => unknown) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(quoteErrorMessage(t, failure));
    } finally {
      setBusy(null);
    }
  };

  const webInput =
    Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null;
  const numberField = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    testID: string,
  ) => (
    <View style={styles.numberBox}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={v => {
          onChange(v);
          setError(null);
        }}
        keyboardType="decimal-pad"
        placeholder="0"
        placeholderTextColor={colors.faint}
        selectionColor={ACCENT}
        accessibilityLabel={label}
        style={[styles.numberInput, webInput]}
        testID={testID}
      />
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.backdrop}>
          <Pressable
            style={styles.dismiss}
            onPress={onClose}
            accessibilityLabel={t('common.close')}
          />
          <View
            style={[styles.sheet, { paddingBottom: insets.bottom + space.md }]}
            accessibilityViewIsModal
            testID="quote-editor"
          >
            <View style={styles.grabber} />
            <View style={styles.titleRow}>
              <Text style={styles.title} accessibilityRole="header">
                {editing ? t('quotes.editTitle') : t('quotes.newTitle')}
              </Text>
              <Pressable
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                style={styles.closeButton}
              >
                <Icon name="close" size={22} color={colors.inkMuted} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.body}
              keyboardShouldPersistTaps="handled"
            >
              <TextField
                label={t('quotes.item')}
                value={item}
                onChangeText={v => {
                  setItem(v);
                  setError(null);
                }}
                testID="quote-item"
              />
              {sku ? (
                <View style={styles.stockRow} testID="quote-stock">
                  <Icon name="package" size={16} color={colors.inkMuted} />
                  <Text style={styles.stockText}>
                    {t('quotes.fromStock', {
                      name: sku.name,
                      qty: formatQty(sku.current_qty, sku.unit),
                    })}
                  </Text>
                </View>
              ) : stockFor && item.trim() ? (
                <View style={styles.warn} testID="quote-not-in-stock">
                  <Icon name="warning" size={16} color={colors.marigoldDeep} />
                  <Text style={styles.warnText}>{t('quotes.notInStock')}</Text>
                </View>
              ) : null}

              <View>
                <Text style={styles.fieldLabel}>{t('quotes.unit')}</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.units}
                >
                  {OFFER_UNITS.map(u => (
                    <Pressable
                      key={u}
                      onPress={() => setUnit(u)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: unit === u }}
                      style={[
                        styles.unitChip,
                        unit === u ? styles.unitChipOn : null,
                      ]}
                      testID={`quote-unit-${u}`}
                    >
                      <Text
                        style={[
                          styles.unitText,
                          unit === u ? styles.unitTextOn : null,
                        ]}
                      >
                        {u}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
                {sku && unitMismatch ? (
                  <Pressable
                    onPress={() => {
                      setUnit(sku.unit);
                      setError(null);
                    }}
                    accessibilityRole="button"
                    style={[styles.warn, styles.unitFix]}
                    testID="quote-use-stock-unit"
                  >
                    <Icon
                      name="warning"
                      size={16}
                      color={colors.marigoldDeep}
                    />
                    <Text style={styles.warnText}>
                      {t('quotes.useStockUnit', { unit: sku.unit })}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.row}>
                {numberField(
                  t('quotes.qty', { unit }),
                  qty,
                  setQty,
                  'quote-qty',
                )}
                {numberField(
                  t('quotes.price', { unit }),
                  price,
                  setPrice,
                  'quote-price',
                )}
              </View>
              {numberField(
                t('quotes.supplierPrice', { unit }),
                supplier,
                setSupplier,
                'quote-supplier',
              )}

              {saving > 0 ? (
                <View style={styles.good} testID="quote-saving">
                  <Icon
                    name="check-circle"
                    size={16}
                    color={colors.successText}
                  />
                  <Text style={styles.goodText}>
                    {t('quotes.cheaperBy', {
                      amount: formatInr(saving),
                      unit,
                    })}
                  </Text>
                </View>
              ) : current.supplier_price && current.price > 0 ? (
                <View style={styles.warn} testID="quote-not-cheaper">
                  <Icon name="warning" size={16} color={colors.marigoldDeep} />
                  <Text style={styles.warnText}>{t('quotes.notCheaper')}</Text>
                </View>
              ) : null}

              <TextField
                label={t('quotes.note')}
                value={note}
                onChangeText={setNote}
                testID="quote-note"
              />

              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>{t('quotes.total')}</Text>
                <Text style={styles.total} testID="quote-total">
                  {formatInr(quoteValue(current))}
                </Text>
              </View>
              {error ? (
                <Text style={styles.error} accessibilityRole="alert">
                  {error}
                </Text>
              ) : null}
            </ScrollView>

            <View style={styles.footer}>
              <BigButton
                label={t('quotes.save')}
                icon="check"
                onPress={save}
                loading={busy === 'save'}
                disabled={busy !== null}
                testID="quote-save"
              />
              {editing && onDelete && draft.id ? (
                <BigButton
                  label={t('quotes.delete')}
                  icon="trash"
                  variant="outline"
                  onPress={() => void run('delete', () => onDelete(draft.id!))}
                  loading={busy === 'delete'}
                  disabled={busy !== null}
                  testID="quote-delete"
                />
              ) : null}
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: overlay },
  dismiss: { flex: 1 },
  sheet: {
    maxHeight: '94%',
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    paddingHorizontal: screenPadding,
    paddingTop: space.md,
    gap: space.md,
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.rule,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { ...type.title, color: colors.ink },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { gap: space.md, paddingBottom: space.sm },
  row: { flexDirection: 'row', gap: space.md },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.inkMuted,
    marginBottom: 6,
  },
  numberBox: { flex: 1 },
  numberInput: {
    minHeight: 52,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colors.rule,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    fontSize: 18,
    fontWeight: '600',
    color: colors.ink,
    ...tabularNums,
  },
  units: { gap: 6, paddingVertical: 2 },
  unitChip: {
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.rule,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unitChipOn: {
    backgroundColor: colors.marigold,
    borderColor: colors.marigold,
  },
  unitText: { fontSize: 15, fontWeight: '600', color: colors.inkSoft },
  unitTextOn: { color: colors.onAccent },
  good: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    backgroundColor: colors.successWash,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  goodText: { fontSize: 14, fontWeight: '700', color: colors.successText },
  warn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    backgroundColor: colors.warningBg,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  unitFix: { marginTop: space.sm },
  stockRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stockText: { flex: 1, fontSize: 13.5, color: colors.inkMuted },
  warnText: { fontSize: 14, fontWeight: '600', color: colors.marigoldDeep },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  totalLabel: { fontSize: 16, fontWeight: '600', color: colors.inkSoft },
  total: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.6,
    color: colors.ink,
    ...tabularNums,
  },
  error: { fontSize: 14.5, fontWeight: '600', color: colors.danger },
  footer: { gap: space.sm },
});
