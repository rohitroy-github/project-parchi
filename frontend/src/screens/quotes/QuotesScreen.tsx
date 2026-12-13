/**
 * Quotes: kirana shops selling surplus to each other.
 *
 * Sell (my offers): say it — "Mere paas 50 kilo atta extra hai, 430 rupaye
 * kilo, supplier 440 de raha hai" — check it in the form, save. Shops nearby
 * see it. Where speech-to-text isn't available the same sentence can be typed,
 * or "Haath se likho" opens a blank form. Offers can be changed, marked sold
 * or deleted.
 *
 * Buy (nearby): active offers from other shops in the same city, cheapest
 * against what this shop pays its supplier, with Call / WhatsApp to the seller.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import type { SKU } from '../../api/protocol';
import { Icon } from '../../components/Icon';
import { MicButton } from '../../components/MicButton';
import { PageHeader } from '../../components/PageHeader';
import { formatInr, relativeDay } from '../../format';
import { getLanguage, localeFor } from '../../i18n';
import { log } from '../../log';
import { matchSku } from '../../state/noteEdit';
import { useQuotes } from '../../state/QuotesProvider';
import {
  costPerUnit,
  fitToStock,
  emptyDraft,
  parseQuoteSpeech,
  quoteValue,
  savingPerUnit,
  type NearbyQuote,
  type QuoteDraft,
  type ResaleQuote,
} from '../../state/quotes';
import { useSession } from '../../state/SessionProvider';
import { createRecognizer, type Recognizer } from '../../voice/recognizer';
import {
  ACCENT,
  colors,
  radius,
  screenPadding,
  space,
  tabularNums,
  type,
} from '../../theme';
import { QuoteEditorSheet, quoteErrorMessage } from './QuoteEditorSheet';

type Props = {
  onOpenMenu(): void;
  recognizer?: Recognizer;
};

type Tab = 'sell' | 'buy';
type Editor = { key: number; open: boolean; draft: QuoteDraft };

/** Open the phone's dialer / WhatsApp with the seller. */
function contact(kind: 'call' | 'whatsapp', quote: NearbyQuote, text: string) {
  const phone = quote.seller.phone.replace(/\D/g, '').slice(-10);
  const url =
    kind === 'call'
      ? `tel:+91${phone}`
      : `https://wa.me/91${phone}?text=${encodeURIComponent(text)}`;
  log.info('quotes', `${kind} ${quote.seller.shop_name} about ${quote.item}`);
  Linking.openURL(url).catch(error =>
    log.warn('quotes', `could not open ${kind}`, error),
  );
}

export function QuotesScreen({ onOpenMenu, recognizer: injected }: Props) {
  const { t } = useTranslation();
  const { backend } = useSession();
  const {
    seller,
    mine,
    nearby,
    nearbySample,
    status,
    refresh,
    save,
    setStatus,
    remove,
  } = useQuotes();
  const recognizer = useMemo(() => injected ?? createRecognizer(), [injected]);
  const [tab, setTab] = useState<Tab>('sell');
  const [editor, setEditor] = useState<Editor>({
    key: 0,
    open: false,
    draft: emptyDraft(),
  });
  const [skus, setSkus] = useState<SKU[]>([]);
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState('');
  const [typed, setTyped] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [showSold, setShowSold] = useState(false);
  /** Only react to listening this screen started (the chat has a recognizer too). */
  const ownsMic = useRef(false);

  // Offers load when this page opens (not at app start); they give up after
  // a few seconds, and "Try again" asks once more.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The shop's stock: what it pays suppliers (to compare nearby offers) and
  // the supplier price to suggest for its own offers.
  useEffect(() => {
    let alive = true;
    backend.rest
      .getInventory()
      .then(r => {
        if (alive) setSkus(r.items);
      })
      .catch(error => log.warn('quotes', 'could not load stock', error));
    return () => {
      alive = false;
    };
  }, [backend]);

  /** What this shop pays per unit for the item, if it stocks it. */
  const costOf = (item: string, unit: string) => {
    const sku = matchSku(item, skus);
    return sku ? costPerUnit(sku, unit) : null;
  };

  const open = (draft: QuoteDraft) =>
    setEditor(e => ({ key: e.key + 1, open: true, draft }));
  const close = () => setEditor(e => ({ ...e, open: false }));

  const fromSpeech = (text: string) => {
    const drafts = parseQuoteSpeech(text);
    log.info('quotes', `dictated offer: ${drafts.length} items`);
    const first = drafts[0] ?? { ...emptyDraft(), note: '' };
    setHint(
      drafts.length === 0
        ? t('quotes.notUnderstood')
        : drafts.length > 1
        ? t('quotes.oneAtATime')
        : null,
    );
    // Put it in the stock item's unit ("50 kg" of a 5 kg packet → 10 packet).
    const sku = first.item ? matchSku(first.item, skus) : null;
    const fitted = sku ? fitToStock(first, sku) : first;
    open({
      ...fitted,
      supplier_price: fitted.supplier_price ?? costOf(fitted.item, fitted.unit),
    });
  };
  const fromSpeechRef = useRef(fromSpeech);
  useEffect(() => {
    fromSpeechRef.current = fromSpeech;
  });

  useEffect(() => {
    const offs = [
      recognizer.onPartial(text => {
        if (ownsMic.current) setPartial(text);
      }),
      recognizer.onFinal(text => {
        if (!ownsMic.current) return;
        ownsMic.current = false;
        setListening(false);
        setPartial('');
        fromSpeechRef.current(text);
      }),
      recognizer.onError(kind => {
        if (!ownsMic.current) return;
        log.warn('mic', `offer dictation stopped: ${kind}`);
        ownsMic.current = false;
        setListening(false);
        setPartial('');
        setHint(t('quotes.micFailed'));
      }),
      recognizer.onEnd(() => {
        if (!ownsMic.current) return;
        ownsMic.current = false;
        setListening(false);
      }),
    ];
    return () => offs.forEach(off => off());
  }, [recognizer, t]);

  const onMic = async () => {
    setHint(null);
    if (listening) {
      recognizer.stop();
      return;
    }
    if (!recognizer.available) {
      setHint(t('quotes.typeInstead'));
      return;
    }
    ownsMic.current = true;
    const started = await recognizer.start(localeFor(getLanguage()));
    ownsMic.current = started;
    setListening(started);
  };

  const submitTyped = () => {
    if (!typed.trim()) return;
    fromSpeech(typed);
    setTyped('');
  };

  const active = mine.filter(q => q.status === 'active');
  const sold = mine.filter(q => q.status === 'sold');
  const language = getLanguage();
  const when = (iso: string) => relativeDay(iso, language);
  const per = (q: { price: number; unit: string }) =>
    t('quotes.perUnit', { price: formatInr(q.price), unit: q.unit });

  /** While the lists load, or when the server couldn't be reached. */
  const listState =
    status === 'idle' || status === 'loading' ? (
      <View style={styles.emptyBox} testID="quotes-loading">
        <ActivityIndicator color={colors.marigoldDeep} />
        <Text style={styles.empty}>{t('quotes.loading')}</Text>
      </View>
    ) : status === 'failed' ? (
      <View style={styles.emptyBox} testID="quotes-load-failed">
        <Icon name="warning" size={28} color={colors.marigoldDeep} />
        <Text style={styles.empty}>{t('quotes.loadFailed')}</Text>
        <Pressable
          onPress={() => void refresh()}
          accessibilityRole="button"
          style={styles.manual}
          testID="quotes-retry"
        >
          <Text style={styles.manualText}>{t('error.retry')}</Text>
        </Pressable>
      </View>
    ) : null;

  // ---- my offer ----
  const myCard = (quote: ResaleQuote) => {
    const isSold = quote.status === 'sold';
    const saving = savingPerUnit(quote.price, quote.supplier_price);
    return (
      <View
        key={quote.id}
        style={[styles.card, isSold ? styles.cardSold : null]}
      >
        {/* The offer opens the form; Mark sold sits outside it (no button in a button). */}
        <Pressable
          onPress={() => open(quote)}
          accessibilityRole="button"
          accessibilityHint={t('quotes.tapToEdit')}
          style={({ pressed }) => [
            styles.cardTap,
            pressed ? styles.pressed : null,
          ]}
          testID={`quote-card-${quote.id}`}
        >
          <View style={styles.cardHead}>
            <View style={styles.flex}>
              <Text style={styles.item} numberOfLines={1}>
                {quote.item}
              </Text>
              <Text style={styles.meta}>
                {t('quotes.available', { qty: quote.qty, unit: quote.unit })} ·{' '}
                {when(quote.updated_at)}
              </Text>
            </View>
            <View style={styles.priceBox}>
              <Text style={styles.price}>{per(quote)}</Text>
              <View style={[styles.pill, isSold ? styles.pillSold : null]}>
                <Text
                  style={[styles.pillText, isSold ? styles.pillTextSold : null]}
                >
                  {isSold ? t('quotes.statusSold') : t('quotes.statusLive')}
                </Text>
              </View>
            </View>
          </View>
          {quote.supplier_price ? (
            <Text
              style={saving > 0 ? styles.cheaper : styles.notCheaper}
              testID={`quote-compare-${quote.id}`}
            >
              {saving > 0
                ? t('quotes.vsSupplier', {
                    supplier: formatInr(quote.supplier_price),
                    amount: formatInr(saving),
                    unit: quote.unit,
                  })
                : t('quotes.notCheaperThan', {
                    supplier: formatInr(quote.supplier_price),
                  })}
            </Text>
          ) : null}
          {quote.note ? <Text style={styles.note}>“{quote.note}”</Text> : null}
        </Pressable>
        <View style={styles.cardFoot}>
          <Text style={styles.worth}>
            {t('quotes.worth', { amount: formatInr(quoteValue(quote)) })}
          </Text>
          <Pressable
            onPress={() => {
              setHint(null);
              setStatus(quote.id, isSold ? 'active' : 'sold').catch(failure =>
                setHint(quoteErrorMessage(t, failure)),
              );
            }}
            accessibilityRole="button"
            style={styles.textButton}
            testID={`quote-status-${quote.id}`}
          >
            <Icon
              name={isSold ? 'arrow-left' : 'check'}
              size={15}
              color={colors.marigoldDeep}
            />
            <Text style={styles.textButtonText}>
              {isSold ? t('quotes.relist') : t('quotes.markSold')}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  };

  // ---- another shop's offer ----
  const nearbyCard = (quote: NearbyQuote) => {
    const myCost = costOf(quote.item, quote.unit);
    const compareWith = myCost ?? quote.supplier_price;
    const saving = savingPerUnit(quote.price, compareWith);
    const message = t('quotes.whatsappText', {
      shopkeeper: quote.seller.shopkeeper_name,
      qty: quote.qty,
      unit: quote.unit,
      item: quote.item,
      price: formatInr(quote.price),
      shop: seller.shop_name,
    });
    return (
      <View
        key={quote.id}
        style={styles.card}
        testID={`nearby-card-${quote.id}`}
      >
        <View style={styles.cardHead}>
          <View style={styles.avatar}>
            <Icon name="storefront" size={20} color={colors.marigoldDeep} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.shop} numberOfLines={1}>
              {quote.seller.shop_name}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {quote.seller.shopkeeper_name} · {when(quote.updated_at)}
            </Text>
          </View>
        </View>
        <View style={styles.offerBox}>
          <View style={styles.flex}>
            <Text style={styles.item} numberOfLines={2}>
              {quote.item}
            </Text>
            <Text style={styles.meta}>
              {t('quotes.available', { qty: quote.qty, unit: quote.unit })}
            </Text>
          </View>
          <Text style={styles.price}>{per(quote)}</Text>
        </View>
        {compareWith ? (
          <Text
            style={saving > 0 ? styles.cheaper : styles.notCheaper}
            testID={`nearby-compare-${quote.id}`}
          >
            {saving > 0
              ? t(myCost ? 'quotes.vsYourCost' : 'quotes.vsSupplier', {
                  supplier: formatInr(compareWith),
                  amount: formatInr(saving),
                  unit: quote.unit,
                })
              : t('quotes.notCheaperThan', {
                  supplier: formatInr(compareWith),
                })}
          </Text>
        ) : null}
        {quote.note ? <Text style={styles.note}>“{quote.note}”</Text> : null}
        <View style={styles.contactRow}>
          <Pressable
            onPress={() => contact('call', quote, message)}
            disabled={nearbySample}
            accessibilityRole="button"
            accessibilityState={{ disabled: nearbySample }}
            style={[styles.contact, nearbySample ? styles.disabled : null]}
            testID={`nearby-call-${quote.id}`}
          >
            <Icon name="phone" size={17} color={colors.ink} />
            <Text style={styles.contactText}>{t('quotes.call')}</Text>
          </Pressable>
          <Pressable
            onPress={() => contact('whatsapp', quote, message)}
            disabled={nearbySample}
            accessibilityRole="button"
            accessibilityState={{ disabled: nearbySample }}
            style={[
              styles.contact,
              styles.whatsapp,
              nearbySample ? styles.disabled : null,
            ]}
            testID={`nearby-whatsapp-${quote.id}`}
          >
            <Icon name="message" size={17} color={colors.onAccent} />
            <Text style={[styles.contactText, styles.whatsappText]}>
              {t('quotes.whatsapp')}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <PageHeader
        title={t('quotes.title')}
        subtitle={t('quotes.subtitle', { city: seller.city })}
        leading={{ kind: 'menu', onPress: onOpenMenu, label: t('menu.open') }}
      />

      <View style={styles.tabs} accessibilityRole="tablist">
        {(['sell', 'buy'] as const).map(name => (
          <Pressable
            key={name}
            onPress={() => setTab(name)}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === name }}
            style={[styles.tab, tab === name ? styles.tabOn : null]}
            testID={`quotes-tab-${name}`}
          >
            <Text
              style={[styles.tabText, tab === name ? styles.tabTextOn : null]}
            >
              {name === 'sell'
                ? t('quotes.tabSell', { count: active.length })
                : t('quotes.tabBuy', { count: nearby.length })}
            </Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {tab === 'sell' ? (
          <>
            <View style={styles.voice} testID="quotes-voice">
              <View style={styles.voiceTop}>
                <View style={styles.flex}>
                  <Text style={styles.voiceTitle}>
                    {t('quotes.voiceTitle')}
                  </Text>
                  <Text style={styles.voiceExample}>
                    {t('quotes.voiceExample')}
                  </Text>
                </View>
                <MicButton
                  state={listening ? 'listening' : 'idle'}
                  label={listening ? t('voice.listening') : t('quotes.speak')}
                  onPress={onMic}
                  size={64}
                />
              </View>
              {partial ? (
                <Text style={styles.partial} testID="quotes-partial">
                  {partial}
                </Text>
              ) : null}
              <View style={styles.typeRow}>
                <TextInput
                  value={typed}
                  onChangeText={setTyped}
                  placeholder={t('quotes.typePlaceholder')}
                  placeholderTextColor={colors.faint}
                  selectionColor={ACCENT}
                  accessibilityLabel={t('quotes.typePlaceholder')}
                  onSubmitEditing={submitTyped}
                  returnKeyType="done"
                  style={[
                    styles.typeInput,
                    Platform.OS === 'web'
                      ? ({ outlineStyle: 'none' } as object)
                      : null,
                  ]}
                  testID="quotes-type"
                />
                <Pressable
                  onPress={submitTyped}
                  accessibilityRole="button"
                  accessibilityLabel={t('voice.send')}
                  style={styles.typeSend}
                  testID="quotes-type-send"
                >
                  <Icon name="send" size={18} color={colors.onAccent} />
                </Pressable>
              </View>
              {hint ? (
                <Text style={styles.hint} accessibilityRole="alert">
                  {hint}
                </Text>
              ) : null}
              <Pressable
                onPress={() => open(emptyDraft())}
                accessibilityRole="button"
                style={styles.manual}
                testID="quotes-manual"
              >
                <Icon name="pencil" size={16} color={colors.marigoldDeep} />
                <Text style={styles.manualText}>{t('quotes.manual')}</Text>
              </Pressable>
            </View>

            <Text style={styles.section} accessibilityRole="header">
              {t('quotes.myActive')}
            </Text>
            {active.length === 0
              ? listState ?? (
                  <View style={styles.emptyBox}>
                    <Icon name="package" size={28} color={colors.faint} />
                    <Text style={styles.empty}>{t('quotes.emptyMine')}</Text>
                  </View>
                )
              : active.map(myCard)}
            {sold.length > 0 ? (
              <>
                <Pressable
                  onPress={() => setShowSold(s => !s)}
                  accessibilityRole="button"
                  style={styles.toggle}
                  testID="quotes-sold-toggle"
                >
                  <Text style={styles.sectionInline}>
                    {t('quotes.sold', { count: sold.length })}
                  </Text>
                  <View style={showSold ? styles.flipped : undefined}>
                    <Icon
                      name="expand-more"
                      size={20}
                      color={colors.inkMuted}
                    />
                  </View>
                </Pressable>
                {showSold ? sold.map(myCard) : null}
              </>
            ) : null}
          </>
        ) : (
          <>
            {nearbySample && status === 'ready' ? (
              <View style={styles.sampleBanner} testID="quotes-sample-banner">
                <Icon name="warning" size={16} color={colors.marigoldDeep} />
                <Text style={styles.sampleText}>
                  {t('quotes.sampleBanner', { city: seller.city })}
                </Text>
              </View>
            ) : null}
            {nearby.length === 0
              ? listState ?? (
                  <View style={styles.emptyBox}>
                    <Icon name="storefront" size={28} color={colors.faint} />
                    <Text style={styles.empty}>
                      {t('quotes.emptyNearby', { city: seller.city })}
                    </Text>
                  </View>
                )
              : [...nearby]
                  .sort(
                    (a, b) =>
                      savingPerUnit(
                        b.price,
                        costOf(b.item, b.unit) ?? b.supplier_price,
                      ) -
                      savingPerUnit(
                        a.price,
                        costOf(a.item, a.unit) ?? a.supplier_price,
                      ),
                  )
                  .map(nearbyCard)}
          </>
        )}
      </ScrollView>

      <QuoteEditorSheet
        key={editor.key}
        visible={editor.open}
        draft={editor.draft}
        onClose={close}
        stockFor={name => matchSku(name, skus)}
        onSave={async draft => {
          // The form stays open (button busy) until the server answers; on
          // failure it says so and keeps what was typed.
          await save(draft);
          close();
          setTab('sell');
        }}
        onDelete={async id => {
          await remove(id);
          close();
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  flex: { flex: 1, minWidth: 0 },
  content: { padding: screenPadding, gap: space.md, paddingBottom: space.xl },

  tabs: {
    flexDirection: 'row',
    marginHorizontal: screenPadding,
    marginTop: space.md,
    padding: 4,
    gap: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.bubble,
  },
  tab: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabOn: { backgroundColor: colors.card },
  tabText: { fontSize: 15, fontWeight: '600', color: colors.inkMuted },
  tabTextOn: { color: colors.ink },

  voice: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: space.md,
    gap: space.sm,
  },
  voiceTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  voiceTitle: { ...type.heading, color: colors.ink },
  voiceExample: {
    marginTop: 4,
    fontSize: 13.5,
    lineHeight: 19,
    fontStyle: 'italic',
    color: colors.inkSoft,
  },
  partial: { fontSize: 16, fontStyle: 'italic', color: colors.inkSoft },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  typeInput: {
    flex: 1,
    minHeight: 46,
    borderRadius: 23,
    borderWidth: 1,
    borderColor: colors.rule,
    backgroundColor: colors.paper,
    paddingHorizontal: space.lg,
    fontSize: 15,
    color: colors.ink,
  },
  typeSend: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: { fontSize: 14, fontWeight: '600', color: colors.danger },
  manual: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    minHeight: 44,
    borderTopWidth: 1,
    borderTopColor: colors.rule,
    marginTop: space.xs,
    paddingTop: space.sm,
  },
  manualText: { fontSize: 15, fontWeight: '600', color: colors.marigoldDeep },

  section: { ...type.label, color: colors.inkSoft, marginTop: space.sm },
  sectionInline: { ...type.label, color: colors.inkSoft },
  emptyBox: {
    alignItems: 'center',
    gap: space.sm,
    padding: space.xl,
    borderRadius: radius.card,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.rule,
  },
  empty: { fontSize: 15, color: colors.inkMuted, textAlign: 'center' },
  sampleBanner: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'flex-start',
    backgroundColor: colors.warningBg,
    borderRadius: radius.field,
    padding: space.md,
  },
  sampleText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 19,
    color: colors.marigoldDeep,
  },

  card: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: space.md,
    gap: space.sm,
  },
  cardSold: { opacity: 0.7 },
  cardTap: { gap: space.sm },
  pressed: { opacity: 0.85 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.wash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shop: { fontSize: 16, fontWeight: '700', color: colors.ink },
  item: { fontSize: 17, fontWeight: '700', color: colors.ink },
  meta: { fontSize: 13, color: colors.inkMuted, marginTop: 2 },
  priceBox: { alignItems: 'flex-end', gap: 4 },
  price: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: colors.ink,
    ...tabularNums,
  },
  pill: {
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.successWash,
  },
  pillSold: { backgroundColor: colors.bubble },
  pillText: { fontSize: 11.5, fontWeight: '700', color: colors.successText },
  pillTextSold: { color: colors.inkMuted },
  offerBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.paper,
    borderRadius: 14,
    padding: space.md,
  },
  cheaper: { fontSize: 14, fontWeight: '700', color: colors.successText },
  notCheaper: { fontSize: 14, fontWeight: '600', color: colors.marigoldDeep },
  note: { fontSize: 14, fontStyle: 'italic', color: colors.inkSoft },
  cardFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  worth: { fontSize: 13, color: colors.inkMuted, ...tabularNums },
  textButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: space.sm,
  },
  textButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.marigoldDeep,
  },
  contactRow: { flexDirection: 'row', gap: space.sm },
  contact: {
    flex: 1,
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.rule,
  },
  contactText: { fontSize: 15, fontWeight: '600', color: colors.ink },
  whatsapp: { backgroundColor: colors.success, borderColor: colors.success },
  whatsappText: { color: colors.onAccent },
  disabled: { opacity: 0.45 },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 44,
    marginTop: space.sm,
  },
  flipped: { transform: [{ rotate: '180deg' }] },
});
