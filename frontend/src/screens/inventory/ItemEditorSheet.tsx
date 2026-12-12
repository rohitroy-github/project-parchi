/**
 * Add or change one inventory item, in a bottom sheet (after the gluestack
 * Actionsheet): name field, quantity slider with − / + for exact steps, and
 * the sliding unit picker. Delete asks once more before removing.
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
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { BigButton } from '../../components/BigButton';
import { Icon } from '../../components/Icon';
import { Slider } from '../../components/Slider';
import { TextField } from '../../components/TextField';
import { UnitPicker } from '../../components/UnitPicker';
import { formatQty } from '../../format';
import {
  QTY_RANGE,
  UNITS,
  clampQty,
  type InventoryItem,
  type Unit,
} from '../../state/shop';
import {
  colors,
  overlay,
  radius,
  screenPadding,
  space,
  tabularNums,
  tint,
  type,
} from '../../theme';

export type ItemValues = { name: string; qty: number; unit: Unit };

type Props = {
  visible: boolean;
  /** The item being changed, or null to add a new one. */
  item: InventoryItem | null;
  onClose(): void;
  onSave(values: ItemValues): void;
  onDelete?(id: string): void;
};

export function ItemEditorSheet({ visible, item, onClose, onSave, onDelete }: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState(item?.name ?? '');
  const [unit, setUnit] = useState<Unit>(item?.unit ?? 'kg');
  const [qty, setQty] = useState(item?.qty ?? 0);
  const [error, setError] = useState<string | undefined>();
  const [askDelete, setAskDelete] = useState(false);

  const range = QTY_RANGE[unit];
  const unitLabel = (u: Unit) => t(`inventory.units.${u}`);
  const shown = formatQty(qty, unitLabel(unit));

  const changeUnit = (next: Unit) => {
    setUnit(next);
    setQty(q => clampQty(q, next));
  };
  const nudge = (dir: 1 | -1) => setQty(q => clampQty(q + dir * range.step, unit));

  const save = () => {
    if (!name.trim()) {
      setError(t('inventory.nameRequired'));
      return;
    }
    onSave({ name: name.trim(), qty, unit });
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={styles.dismiss}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        />
        <View
          style={[styles.sheet, { paddingBottom: insets.bottom + space.lg }]}
          accessibilityViewIsModal
          testID="item-editor"
        >
          <View style={styles.grabber} />
          <View style={styles.titleRow}>
            <Text style={styles.title} accessibilityRole="header">
              {item ? t('inventory.editItem') : t('inventory.newItem')}
            </Text>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={styles.closeButton}
              hitSlop={6}
            >
              <Icon name="close" size={22} color={colors.inkSoft} />
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.body}
          >
            <TextField
              label={t('inventory.name')}
              value={name}
              onChangeText={text => {
                setName(text);
                if (error) setError(undefined);
              }}
              error={error}
              autoCapitalize="words"
              returnKeyType="done"
              testID="item-name"
            />

            <View style={styles.section}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionLabel}>{t('inventory.quantity')}</Text>
                <Text
                  style={styles.qtyValue}
                  accessibilityLiveRegion="polite"
                  testID="item-qty-value"
                >
                  {shown}
                </Text>
              </View>
              <View style={styles.sliderRow}>
                <Pressable
                  onPress={() => nudge(-1)}
                  accessibilityRole="button"
                  accessibilityLabel={t('inventory.less')}
                  style={styles.stepper}
                  testID="item-qty-less"
                >
                  <Icon name="minus" size={20} color={colors.ink} strokeWidth={2.6} />
                </Pressable>
                <View style={styles.flex}>
                  <Slider
                    value={qty}
                    max={range.max}
                    step={range.step}
                    onChange={setQty}
                    accessibilityLabel={t('inventory.quantity')}
                    valueText={shown}
                    testID="item-qty-slider"
                  />
                </View>
                <Pressable
                  onPress={() => nudge(1)}
                  accessibilityRole="button"
                  accessibilityLabel={t('inventory.more')}
                  style={styles.stepper}
                  testID="item-qty-more"
                >
                  <Icon name="plus" size={20} color={colors.ink} strokeWidth={2.6} />
                </Pressable>
              </View>
              <View style={styles.rangeRow} importantForAccessibility="no-hide-descendants">
                <Text style={styles.rangeText}>0</Text>
                <Text style={styles.rangeText}>
                  {formatQty(range.max, unitLabel(unit))}
                </Text>
              </View>
            </View>

            <View style={styles.section}>
              <Text style={styles.sectionLabel}>{t('inventory.unit')}</Text>
              <UnitPicker
                options={UNITS}
                value={unit}
                onChange={changeUnit}
                labelFor={unitLabel}
                accessibilityLabel={t('inventory.unit')}
                testID="item-unit"
              />
            </View>
          </ScrollView>

          {askDelete && item ? (
            <View style={styles.deleteBox} accessibilityLiveRegion="polite">
              <Text style={styles.deleteAsk}>
                {t('inventory.deleteAsk', { name: item.name })}
              </Text>
              <View style={styles.deleteActions}>
                <Pressable
                  onPress={() => setAskDelete(false)}
                  accessibilityRole="button"
                  style={[styles.smallButton, styles.smallOutline]}
                >
                  <Text style={styles.smallOutlineText}>{t('common.no')}</Text>
                </Pressable>
                <Pressable
                  onPress={() => onDelete?.(item.id)}
                  accessibilityRole="button"
                  style={[styles.smallButton, styles.smallDanger]}
                  testID="item-delete-confirm"
                >
                  <Text style={styles.smallDangerText}>{t('inventory.deleteConfirm')}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.footer}>
              <BigButton
                label={t('inventory.save')}
                icon="check"
                onPress={save}
                testID="item-save"
              />
              {item && onDelete ? (
                <Pressable
                  onPress={() => setAskDelete(true)}
                  accessibilityRole="button"
                  style={styles.deleteLink}
                  testID="item-delete"
                >
                  <Icon name="trash" size={18} color={colors.danger} />
                  <Text style={styles.deleteText}>{t('inventory.delete')}</Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: overlay },
  dismiss: { flex: 1 },
  sheet: {
    maxHeight: '92%',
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
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { ...type.title, color: colors.ink },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { gap: space.xl, paddingBottom: space.sm },
  section: { gap: space.sm },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  sectionLabel: { ...type.label, color: colors.inkSoft },
  qtyValue: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.6,
    color: colors.ink,
    ...tabularNums,
  },
  sliderRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  stepper: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.bubble,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 56 + 15,
    marginTop: -6,
  },
  rangeText: { fontSize: 12.5, color: colors.inkMuted, ...tabularNums },
  footer: { gap: space.sm },
  deleteLink: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  deleteText: { fontSize: 16, fontWeight: '600', color: colors.danger },
  deleteBox: {
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.field,
    backgroundColor: tint(colors.danger, 0.06),
    borderWidth: 1,
    borderColor: tint(colors.danger, 0.25),
  },
  deleteAsk: { ...type.body, fontWeight: '600', color: colors.ink },
  deleteActions: { flexDirection: 'row', gap: space.sm },
  smallButton: {
    flex: 1,
    minHeight: 52,
    borderRadius: radius.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallOutline: { borderWidth: 1.5, borderColor: colors.rule, backgroundColor: colors.card },
  smallOutlineText: { fontSize: 16, fontWeight: '600', color: colors.ink },
  smallDanger: { backgroundColor: colors.danger },
  smallDangerText: { fontSize: 16, fontWeight: '700', color: colors.onAccent },
});
