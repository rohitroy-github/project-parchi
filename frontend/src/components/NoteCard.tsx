/**
 * NoteCard — what a photographed handwritten list (parchi) says, matched to the
 * shop's stock, with the two things to do next: add it to stock, or order it at
 * the best price. Same card look as ConfirmCard. Nothing changes until a button
 * is tapped.
 *
 * The reader can get a line wrong, so each line has ✏️: fix the name, amount or
 * unit, link it to the right shop item, or remove it; "Item jodo" adds a line it
 * missed. Items the shop doesn't keep are listed above the buttons: they can be
 * ordered but not added to stock.
 *
 * "Add to stock" adds the list once; the card then closes and what was added
 * shows as a reply in the conversation (stockedMessage). "Order" asks the voice
 * agent with the list as it is now, corrections included.
 */
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  NoteItem,
  NoteStockedItem,
  NoteStockResponse,
  SKU,
} from '../api/protocol';
import { formatQty } from '../format';
import {
  EDIT_UNITS,
  findSkus,
  matchSku,
  noteLine,
  parseQty,
} from '../state/noteEdit';
import { ACCENT, colors, radius, space, tabularNums, touch } from '../theme';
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
      /** The shopkeeper corrected the list, so it no longer matches what the backend read. */
      edited?: boolean;
    }
  | { status: 'error'; uri: string };

type Props = {
  note: NoteState;
  /** The shop's items, to link a corrected line to (empty until loaded). */
  skus?: SKU[];
  /** The list after a correction. */
  onChange?: (items: NoteItem[]) => void;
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

/** Lines the shop doesn't keep: "maida, kaju". */
export const missingItems = (items: NoteItem[]): string[] =>
  items.filter(i => i.sku_id === null).map(i => i.item);

export function NoteCard({
  note,
  skus = [],
  onChange,
  onRestock,
  onOrder,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const items = note.status === 'ready' ? note.items : [];
  const adding = note.status === 'ready' && note.adding === true;
  /** The line being corrected: its index, items.length for a new one, or null. */
  const [editing, setEditing] = useState<number | null>(null);
  const editable = note.status === 'ready' && !!onChange && !adding;
  const missing = missingItems(items);

  const save = (index: number, line: NoteItem) => {
    const next = [...items];
    next[index] = line;
    onChange?.(next);
    setEditing(null);
  };
  const remove = (index: number) => {
    onChange?.(items.filter((_, i) => i !== index));
    setEditing(null);
  };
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
        if (editing === i) {
          return (
            <LineEditor
              key={`edit-${i}`}
              line={item}
              skus={skus}
              onSave={line => save(i, line)}
              onRemove={() => remove(i)}
              onCancel={() => setEditing(null)}
            />
          );
        }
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
            {editable && editing === null ? (
              <Pressable
                onPress={() => setEditing(i)}
                accessibilityRole="button"
                accessibilityLabel={t('note.editLine', {
                  name: item.sku_name ?? item.item,
                })}
                style={styles.edit}
                hitSlop={6}
                testID={`note-edit-${i}`}
              >
                <Icon name="pencil" size={17} color={colors.inkMuted} />
              </Pressable>
            ) : null}
          </View>
        );
      })}

      {editing === items.length ? (
        <LineEditor
          line={null}
          skus={skus}
          onSave={line => save(items.length, line)}
          onCancel={() => setEditing(null)}
        />
      ) : editable && editing === null ? (
        <Pressable
          onPress={() => setEditing(items.length)}
          accessibilityRole="button"
          style={styles.addLine}
          testID="note-add-line"
        >
          <Icon name="plus" size={17} color={colors.marigoldDeep} />
          <Text style={styles.addLineText}>{t('note.addLine')}</Text>
        </Pressable>
      ) : null}

      {missing.length > 0 && editing === null ? (
        <View style={styles.missing} testID="note-missing">
          <Icon name="warning" size={17} color={colors.marigoldDeep} />
          <Text style={styles.missingText}>
            {t('note.missing', { list: missing.join(', ') })}
          </Text>
        </View>
      ) : null}

      {note.status === 'ready' && note.addFailed ? (
        <Text style={styles.failed} accessibilityLiveRegion="polite">
          {t('note.addFailed')}
        </Text>
      ) : null}

      {items.length > 0 && editing === null ? (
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

type EditorProps = {
  /** The line to correct, or null for a new one. */
  line: NoteItem | null;
  skus: SKU[];
  onSave: (line: NoteItem) => void;
  onRemove?: () => void;
  onCancel: () => void;
};

/**
 * One line, being corrected: name, amount, unit and which shop item it is.
 * Typing a name links the shop item it surely means; the chips under it pick
 * another, or none ("not kept in the shop").
 */
function LineEditor({ line, skus, onSave, onRemove, onCancel }: EditorProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(line?.item ?? '');
  const [qty, setQty] = useState(line && line.qty > 0 ? String(line.qty) : '');
  const [unit, setUnit] = useState(line?.unit || 'kg');
  const initialSku = line?.sku_id
    ? skus.find(s => s.sku_id === line.sku_id) ?? null
    : null;
  // undefined: follow the name; a SKU or null: what the shopkeeper picked.
  const [picked, setPicked] = useState<SKU | null | undefined>(
    line?.sku_id ? initialSku ?? undefined : undefined,
  );
  const linked = picked !== undefined ? picked : matchSku(name, skus);
  const suggestions = findSkus(name, skus);
  if (linked && !suggestions.some(s => s.sku_id === linked.sku_id)) {
    suggestions.unshift(linked);
  }
  const units = EDIT_UNITS.includes(unit) ? EDIT_UNITS : [unit, ...EDIT_UNITS];
  const canSave = name.trim().length > 0;

  const save = () => {
    if (!canSave) return;
    const written = { item: name, qty: parseQty(qty), unit };
    if (linked) {
      onSave(noteLine(written, linked));
    } else if (line?.sku_id && picked === undefined && !initialSku) {
      // Shop items haven't loaded: keep the link the backend made.
      onSave({ ...line, ...written, item: name.trim() });
    } else {
      onSave(noteLine(written, null));
    }
  };

  const webInput =
    Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null;

  return (
    <View style={styles.editor} testID="note-editor">
      <Text style={styles.editLabel}>{t('note.editName')}</Text>
      <TextInput
        value={name}
        onChangeText={text => {
          setName(text);
          setPicked(undefined);
        }}
        placeholder={t('note.editNamePlaceholder')}
        placeholderTextColor={colors.faint}
        selectionColor={ACCENT}
        accessibilityLabel={t('note.editName')}
        style={[styles.field, webInput]}
        autoFocus={line === null}
        testID="note-edit-name"
      />

      <Text style={styles.editLabel}>{t('note.editQty')}</Text>
      <View style={styles.qtyRow}>
        <TextInput
          value={qty}
          onChangeText={setQty}
          keyboardType="decimal-pad"
          placeholder="0"
          placeholderTextColor={colors.faint}
          selectionColor={ACCENT}
          accessibilityLabel={t('note.editQty')}
          style={[styles.field, styles.qtyField, webInput]}
          testID="note-edit-qty"
        />
        <View style={styles.chipWrap}>
          {units.map(u => (
            <Pressable
              key={u}
              onPress={() => setUnit(u)}
              accessibilityRole="radio"
              accessibilityState={{ selected: u === unit }}
              style={[styles.chip, u === unit ? styles.chipOn : null]}
              testID={`note-unit-${u}`}
            >
              <Text
                style={[styles.chipText, u === unit ? styles.chipTextOn : null]}
              >
                {u}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {skus.length > 0 ? (
        <>
          <Text style={styles.editLabel}>{t('note.shopItem')}</Text>
          <View style={styles.chipWrap}>
            {suggestions.map(sku => {
              const on = linked?.sku_id === sku.sku_id;
              return (
                <Pressable
                  key={sku.sku_id}
                  onPress={() => setPicked(sku)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  style={[styles.chip, on ? styles.chipOn : null]}
                  testID={`note-link-${sku.sku_id}`}
                >
                  <Text
                    style={[styles.chipText, on ? styles.chipTextOn : null]}
                  >
                    {sku.name}
                  </Text>
                </Pressable>
              );
            })}
            <Pressable
              onPress={() => setPicked(null)}
              accessibilityRole="radio"
              accessibilityState={{ selected: !linked }}
              style={[styles.chip, !linked ? styles.chipOff : null]}
              testID="note-link-none"
            >
              <Text
                style={[styles.chipText, !linked ? styles.chipTextOff : null]}
              >
                {t('note.notKept')}
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}

      <View style={styles.editActions}>
        {onRemove ? (
          <Pressable
            onPress={onRemove}
            accessibilityRole="button"
            style={[styles.editButton, styles.removeButton]}
            testID="note-edit-remove"
          >
            <Icon name="trash" size={16} color={colors.danger} />
            <Text style={styles.removeText}>{t('note.remove')}</Text>
          </Pressable>
        ) : null}
        <View style={styles.flex} />
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          style={styles.editButton}
          testID="note-edit-cancel"
        >
          <Text style={styles.cancelText}>{t('note.cancel')}</Text>
        </Pressable>
        <Pressable
          onPress={save}
          disabled={!canSave}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSave }}
          style={[
            styles.editButton,
            styles.saveButton,
            canSave ? null : styles.saveOff,
          ]}
          testID="note-edit-save"
        >
          <Icon name="check" size={16} color={colors.onAccent} />
          <Text style={styles.saveText}>{t('note.saveLine')}</Text>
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
  edit: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    alignSelf: 'flex-start',
    minHeight: touch.min,
    paddingHorizontal: space.xs,
  },
  addLineText: { fontSize: 15, fontWeight: '600', color: colors.marigoldDeep },
  missing: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    backgroundColor: colors.wash,
    borderRadius: 12,
    padding: space.sm,
  },
  missingText: { flex: 1, fontSize: 13.5, lineHeight: 19, color: colors.ink },
  editor: {
    backgroundColor: colors.paper,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.marigold,
    padding: space.md,
    gap: space.xs,
  },
  editLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: colors.inkMuted,
    marginTop: space.xs,
  },
  field: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.rule,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    fontSize: 16,
    color: colors.ink,
  },
  qtyRow: { gap: space.sm },
  qtyField: { width: 110, ...tabularNums },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    minHeight: 34,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.rule,
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.marigold, borderColor: colors.marigold },
  chipOff: { backgroundColor: colors.wash, borderColor: colors.marigoldDeep },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.inkSoft },
  chipTextOn: { color: colors.onAccent },
  chipTextOff: { color: colors.marigoldDeep },
  editActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginTop: space.sm,
  },
  editButton: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    borderRadius: 20,
  },
  removeButton: { paddingHorizontal: space.sm },
  removeText: { fontSize: 14.5, fontWeight: '600', color: colors.danger },
  cancelText: { fontSize: 14.5, fontWeight: '600', color: colors.inkSoft },
  saveButton: { backgroundColor: colors.marigold },
  saveOff: { opacity: 0.45 },
  saveText: { fontSize: 14.5, fontWeight: '700', color: colors.onAccent },
  actions: { gap: space.sm, marginTop: space.xs },
});
