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
import { formatInr } from '../../format';
import {
  missingFields,
  QuoteInventoryError,
  quoteValue,
  savingPerUnit,
  type QuoteDraft,
} from '../../state/quotes';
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
};

export function QuoteEditorSheet({
  visible,
  draft,
  onClose,
  onSave,
  onDelete,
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

  const current: QuoteDraft = {
    id: draft.id,
    sku_id: item.trim() === draft.item.trim() ? draft.sku_id : undefined,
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
    void run('save', () => onSave(current));
  };

  const run = async (what: 'save' | 'delete', action: () => unknown) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await action();
    } catch (error) {
      setError(
        error instanceof QuoteInventoryError
          ? t(
              error.reason === 'ambiguous'
                ? 'quotes.inventoryAmbiguous'
                : 'quotes.inventoryNotFound',
            )
          : t('quotes.saveFailed'),
      );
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
