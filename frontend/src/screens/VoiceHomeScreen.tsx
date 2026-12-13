/**
 * The demo screen (SPEC §5.2 + §5.3 + §5.4, folded into one for 6 Dec):
 * greeting → big mic → live transcript → Parchi's reply shown and spoken →
 * ConfirmCard when the backend stages an order → Haan sends it.
 * The camera button reads a photo of a handwritten list (NoteCard); its buttons
 * ask the agent to add the list to stock or order it at the best price.
 *
 * Speech-to-text needs the development build; in Expo Go the typing row is the
 * way in, and the rest of the flow is identical.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
  LinearTransition,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/AuthProvider';
import { getLanguage, localeFor } from '../i18n';
import { useSession } from '../state/SessionProvider';
import type { Bubble } from '../state/session';
import type { NoteItem, SKU } from '../api/protocol';
import {
  ACCENT,
  accentShadow,
  colors,
  radius,
  screenPadding,
  space,
  touch,
  type,
} from '../theme';
import {
  pickNotePhoto,
  type PhotoPicker,
  type PhotoSource,
} from '../camera/notePhoto';
import { ConfirmCard } from '../components/ConfirmCard';
import {
  NoteCard,
  noteList,
  stockedMessage,
  type NoteState,
} from '../components/NoteCard';
import { PhotoSourceSheet } from '../components/PhotoSourceSheet';
import { Icon } from '../components/Icon';
import { MicButton, type MicState } from '../components/MicButton';
import { SuggestionChip } from '../components/SuggestionChip';
import {
  createRecognizer,
  type Recognizer,
  type RecognizerError,
} from '../voice/recognizer';
import { createSpeaker, type Speaker } from '../voice/speaker';
import { log } from '../log';
import { asksForInventory } from '../state/inventoryQuestion';
import {
  asksForPendingBalance,
  asksForRefill,
  noteAnswer,
} from '../state/chatIntents';
import { refillPlan } from '../state/refill';
import { formatInr, formatQty } from '../format';

type Props = {
  /** Tests inject fakes; the app uses the phone's recognizer and voice. */
  recognizer?: Recognizer;
  speaker?: Speaker;
  /** Tests inject a fake; the app uses the camera / gallery. */
  pickPhoto?: PhotoPicker;
  /** Shows ☰ left of the shop icon; opens the menu (Inventory, Orders). */
  onOpenMenu?: () => void;
  /** Opens the Inventory page; asking about the whole stock shows a button for it. */
  onOpenInventory?: () => void;
};

const CHIP_KEYS = ['chips.order', 'chips.attaQuery', 'chips.udhaar'] as const;

export function VoiceHomeScreen({
  recognizer: injectedRec,
  speaker: injectedSpk,
  pickPhoto = pickNotePhoto,
  onOpenMenu,
  onOpenInventory,
}: Props) {
  const { t } = useTranslation();
  const auth = useAuth();
  const { state, actions, backend, audio } = useSession();
  // Live backend + working audio: stream the mic to Gemini and play its own voice.
  // Otherwise (mock backend, Expo Go): phone speech-to-text → text_input, phone TTS.
  const liveVoice = backend.mode === 'live' && audio.available;
  const recognizer = useMemo(
    () => injectedRec ?? createRecognizer(),
    [injectedRec],
  );
  const speaker = useMemo(() => injectedSpk ?? createSpeaker(), [injectedSpk]);
  const profile = auth.state.status === 'ready' ? auth.state.profile : null;

  const [listening, setListening] = useState(false);
  /** Live mode: the mic is open and streaming; the server decides when a turn ends. */
  const [streaming, setStreaming] = useState(false);
  const [partial, setPartial] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  // The sent card shows for the latest dispatched order until closed.
  const [closedDraftId, setClosedDraftId] = useState<string | null>(null);
  const [photoSheet, setPhotoSheet] = useState(false);
  const [note, setNote] = useState<NoteState | null>(null);
  /** The shop's items, so a corrected list line can be linked to one. */
  const [skus, setSkus] = useState<SKU[]>([]);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const spoken = useRef(new Set<number>());
  /** The latest answerLocally, for listeners set up once (speech-to-text). */
  const answerLocallyRef = useRef<(text: string, shown: boolean) => boolean>(
    () => false,
  );
  /** Live voice: user messages already checked for things the app answers itself. */
  const checkedVoice = useRef(new Set<number>());

  // ---- speech-to-text → text_input ----
  useEffect(() => {
    const errorText: Record<RecognizerError, string> = {
      'no-speech': t('voice.noSpeech'),
      permission: t('voice.permissionTitle'),
      unavailable: t('voice.micUnavailable'),
      other: t('error.generic'),
    };
    const offs = [
      recognizer.onPartial(text => setPartial(text)),
      recognizer.onFinal(text => {
        setPartial('');
        setListening(false);
        if (!answerLocallyRef.current(text, false)) actions.sendText(text);
      }),
      recognizer.onError(kind => {
        log.warn('mic', `speech recognition stopped: ${kind}`);
        setListening(false);
        setPartial('');
        setHint(errorText[kind]);
      }),
      recognizer.onEnd(() => setListening(false)),
    ];
    return () => offs.forEach(off => off());
  }, [recognizer, actions, t]);

  // A dropped connection closes the mic, so nothing streams into the void.
  useEffect(
    () =>
      backend.transport.onStatus(status => {
        if (status !== 'open') {
          actions.stopMic();
          setStreaming(false);
        }
      }),
    [backend, actions],
  );

  const onMic = async () => {
    setHint(null);
    speaker.stop(); // tapping the mic stops Parchi talking (SPEC §5.3)
    if (liveVoice) {
      audio.flush();
      if (streaming) {
        actions.stopMic();
        setStreaming(false);
        return;
      }
      if (state.status !== 'open') {
        setHint(t('voice.disconnected'));
        return;
      }
      const started = await actions.startMic();
      setStreaming(started);
      if (!started) setHint(t('voice.permissionTitle'));
      return;
    }
    if (listening) {
      recognizer.stop();
      return;
    }
    if (!recognizer.available) {
      log.warn('mic', 'speech recognition is not available on this device');
      setHint(t('voice.micUnavailable'));
      return;
    }
    setPartial('');
    setListening(await recognizer.start(localeFor(getLanguage())));
  };

  const send = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setHint(null);
    speaker.stop();
    audio.flush(); // a new question cuts off the old answer
    if (answerLocally(clean, false)) return;
    actions.sendText(clean);
  };

  // ---- photo of a handwritten list → what it says → add to stock / order ----
  const readNote = async (source: PhotoSource) => {
    setPhotoSheet(false);
    setHint(null);
    const photo = await pickPhoto(source);
    if (photo === 'denied') {
      log.warn('note', 'camera or photo permission denied');
      setHint(t('note.permission'));
      return;
    }
    if (!photo) return;
    // The photo is the shopkeeper's message; the list card follows it.
    actions.addPhoto(photo.uri, t('note.photoMessage'));
    setNote({ status: 'reading', uri: photo.uri });
    try {
      const result = await backend.rest.readNote(photo);
      log.info(
        'note',
        `list read: ${result.items.length} lines, ${result.unmatched_items.length} not stocked`,
      );
      setNote({
        status: 'ready',
        uri: photo.uri,
        noteId: result.note_id,
        items: result.items,
      });
      // Ask what to do next, in the chat and out loud; answer by voice or the buttons.
      if (result.items.length > 0) {
        const missing = result.items.filter(i => i.sku_id === null).length;
        actions.addReply(
          [
            t('note.readPrompt', { count: result.items.length }),
            missing > 0 ? t('note.readMissing', { count: missing }) : null,
            t('note.readAsk'),
          ]
            .filter(Boolean)
            .join(' '),
        );
      }
    } catch (error) {
      log.error('note', 'could not read the list photo', error);
      setNote({ status: 'error', uri: photo.uri });
      return;
    }
    // For corrections: the shop's items as they are now.
    backend.rest
      .getInventory()
      .then(response => setSkus(response.items))
      .catch(error =>
        log.warn('note', 'could not load shop items for corrections', error),
      );
  };
  const editNote = (items: NoteItem[]) => {
    if (note?.status !== 'ready') return;
    log.info('note', `list corrected: ${items.length} lines`);
    setNote({ ...note, items, edited: true, addFailed: false });
  };
  // Add to stock goes straight to the backend, which adds each list only once
  // (not through the agent, which could add it again item by item). Order asks
  // the agent with everything, so it can say which items no trader has.
  const restockNote = async () => {
    if (note?.status !== 'ready' || note.adding) return;
    const current = note;
    setNote({ ...current, adding: true, addFailed: false });
    try {
      // As read → the backend adds it once; corrected → added item by item as corrected.
      const result = current.edited
        ? await actions.stockEditedNote(current.noteId, current.items)
        : await actions.stockNote(current.noteId);
      // The list is done: close the card and say what was added in the chat.
      setNote(null);
      actions.addReply(stockedMessage(result, t));
    } catch {
      setNote({ ...current, adding: false, addFailed: true });
    }
  };
  const orderNote = () => {
    if (note?.status !== 'ready') return;
    send(t('note.orderAsk', { list: noteList(note.items) }));
    setNote(null);
  };

  // ---- "stock refill karo": the items running low → the agent finds the cheapest suppliers ----
  const startRefill = async () => {
    let skus;
    try {
      skus = (await backend.rest.getInventory()).items;
    } catch (error) {
      log.error('stock', 'refill: could not load the stock', error);
      actions.addReply(t('refill.failed'));
      return;
    }
    const plan = refillPlan(skus);
    log.info('stock', `refill: ${plan.length} items running low`);
    if (plan.length === 0) {
      actions.addReply(t('refill.nothingLow'));
      return;
    }
    actions.addReply(
      [
        t('refill.low', { count: plan.length }),
        ...plan.map(line =>
          t('refill.line', {
            name: line.name,
            now: formatQty(line.current_qty, line.unit),
            order: formatQty(line.order_qty, line.unit),
          }),
        ),
        t('refill.finding'),
      ].join('\n'),
    );
    actions.askAgent(
      t('refill.ask', {
        list: plan
          .map(line => `${formatQty(line.order_qty, line.unit)} ${line.name}`)
          .join(', '),
      }),
    );
  };

  const showPendingBalance = async () => {
    try {
      const result = await backend.rest.listKhataUsers();
      const due = result.users
        .filter(user => user.balance_due_inr > 0)
        .sort((a, b) => b.balance_due_inr - a.balance_due_inr);
      actions.addReply(
        [
          t('balance.total', { amount: formatInr(result.total_payable_inr) }),
          ...due.map(user =>
            t('balance.line', {
              name: user.user_name,
              amount: formatInr(user.balance_due_inr),
            }),
          ),
        ].join('\n'),
      );
    } catch (error) {
      log.error('chat', 'could not load pending balance', error);
      actions.addReply(t('balance.failed'));
    }
  };

  /**
   * Things the app answers itself instead of the agent. `shown`: the message is
   * already in the chat (live voice); otherwise it's added. True = handled.
   */
  const answerLocally = (text: string, shown: boolean): boolean => {
    const show = () => {
      if (!shown) actions.addUserMessage(text);
    };
    if (note?.status === 'ready' && !note.adding) {
      const answer = noteAnswer(text);
      if (answer) {
        show();
        if (answer === 'stock') void restockNote();
        else orderNote();
        return true;
      }
    }
    if (asksForRefill(text)) {
      show();
      void startRefill();
      return true;
    }
    if (asksForPendingBalance(text)) {
      show();
      void showPendingBalance();
      return true;
    }
    return false;
  };
  useEffect(() => {
    answerLocallyRef.current = answerLocally;
  });

  // Live voice: what was said went to the agent already; the app still acts on
  // the things it handles (list prompt answers, refill, pending balance).
  const lastUser = [...state.bubbles]
    .reverse()
    .find(b => b.role === 'user' && b.final && !b.image && !b.restored);
  // Only what was said to the agent: a message the app answered is done.
  const lastVoice = lastUser && !lastUser.local ? lastUser : undefined;
  useEffect(() => {
    if (!liveVoice || !lastVoice || checkedVoice.current.has(lastVoice.id)) {
      return;
    }
    checkedVoice.current.add(lastVoice.id);
    answerLocallyRef.current(lastVoice.text, true);
  }, [liveVoice, lastVoice]);

  // ---- speak each finished reply once (live voice plays Gemini's audio instead) ----
  const last: Bubble | undefined = state.bubbles[state.bubbles.length - 1];
  useEffect(() => {
    if (
      (!liveVoice || last?.fromApp) &&
      last &&
      last.role === 'assistant' &&
      last.final &&
      !last.restored &&
      !spoken.current.has(last.id)
    ) {
      spoken.current.add(last.id);
      speaker.speak(last.text, {
        locale: localeFor(profile?.preferred_language ?? getLanguage()),
        rate: profile?.voice_rate ?? 1,
      });
    }
  }, [last, speaker, profile, liveVoice]);

  useEffect(() => {
    scroll.current?.scrollToEnd({ animated: true });
  }, [state.bubbles.length, partial, state.draft, note]);

  // Tap or voice "haan" both end in lastDispatchedDraftId, so both show the card.
  const sentDraftId =
    state.lastDispatchedDraftId !== closedDraftId
      ? state.lastDispatchedDraftId
      : null;

  // "Inventory mei kya kya hai?" → a button to the Inventory page under the
  // reply (under the question while the reply is on its way).
  const inventoryButtonAfter = useMemo(
    () =>
      onOpenInventory
        ? inventoryTurnEnds(state.bubbles)
        : new Map<number, number>(),
    [state.bubbles, onOpenInventory],
  );

  // A photo isn't a question to the agent: its card answers it.
  const waitingForReply = last?.role === 'user' && !last.image;
  const micOpen = listening || streaming;
  const micState: MicState = micOpen
    ? 'listening'
    : waitingForReply
    ? 'thinking'
    : 'idle';
  const micLabel = micOpen
    ? t('voice.listening')
    : waitingForReply
    ? t('voice.thinking')
    : t('home.mic');

  const draft =
    state.draft?.status === 'AWAITING_CONFIRMATION' ? state.draft : null;
  const sentOrders = sentDraftId
    ? state.inbox.filter(o => o.draft_id === sentDraftId)
    : [];

  const yes = async () => {
    if (!draft || confirmBusy) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      await actions.confirmDraft(draft.draft_id);
    } catch {
      setConfirmError(t('error.generic'));
    } finally {
      setConfirmBusy(false);
    }
  };
  const no = async () => {
    if (!draft) return;
    try {
      await actions.cancelDraft(draft.draft_id);
    } catch {
      setConfirmError(t('error.generic'));
    }
  };

  const connection =
    state.status === 'open'
      ? null
      : state.status === 'connecting' || state.status === 'idle'
      ? t('voice.connecting')
      : t('voice.disconnected');

  const replay = (text: string) =>
    speaker.speak(text, {
      locale: localeFor(profile?.preferred_language ?? getLanguage()),
      rate: profile?.voice_rate ?? 1,
    });

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={[styles.header, onOpenMenu ? styles.headerWithMenu : null]}>
        {onOpenMenu ? (
          <Pressable
            onPress={onOpenMenu}
            accessibilityRole="button"
            accessibilityLabel={t('menu.open')}
            style={styles.menuButton}
            hitSlop={4}
            testID="open-menu"
          >
            <Icon name="menu" size={24} color={colors.ink} />
          </Pressable>
        ) : null}
        <View style={styles.avatar}>
          <Icon name="storefront" size={20} color={colors.highlight} />
          <View
            style={[styles.presence, connection ? styles.presenceOff : null]}
          />
        </View>
        <View style={styles.flex}>
          <Text
            style={styles.greeting}
            accessibilityRole="header"
            numberOfLines={1}
          >
            {t('home.greeting', {
              name: profile?.shopkeeper_name.split(' ')[0] ?? '',
            })}
          </Text>
          <View style={styles.subRow}>
            <Text style={styles.shop} numberOfLines={1}>
              {connection ?? profile?.shop_name}
            </Text>
            {backend.mode === 'mock' ? (
              <Text style={styles.badge} numberOfLines={1}>
                {t('voice.mock')}
              </Text>
            ) : null}
          </View>
        </View>
        <Pressable
          onPress={() => void auth.signOut()}
          accessibilityRole="button"
          accessibilityLabel={t('auth.logout')}
          style={styles.iconButton}
          testID="logout"
        >
          <Icon name="logout" size={20} color={colors.inkSoft} />
        </Pressable>
      </View>

      {connection ? (
        <Text style={styles.srOnly} accessibilityLiveRegion="polite">
          {connection}
        </Text>
      ) : null}

      <ScrollView
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={styles.thread}
      >
        {state.bubbles.length === 0 ? (
          <Animated.View
            entering={FadeInDown.duration(400)}
            style={styles.hero}
          >
            <View style={styles.heroOrb}>
              <Icon name="wave" size={30} color={colors.highlight} />
            </View>
            <Text style={styles.heroTitle}>{t('home.trySaying')}</Text>
            <View style={styles.chips}>
              {CHIP_KEYS.map(key => (
                <SuggestionChip
                  key={key}
                  label={t(key)}
                  onPress={() => send(t(key))}
                />
              ))}
            </View>
          </Animated.View>
        ) : (
          state.bubbles.map(b => {
            const mine = b.role === 'user';
            return [
              <Animated.View
                key={b.id}
                entering={FadeInDown.duration(260)}
                layout={LinearTransition.duration(240)}
                style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}
              >
                <View
                  style={[
                    styles.bubble,
                    mine ? styles.bubbleMine : styles.bubbleTheirs,
                  ]}
                >
                  {b.image ? (
                    <Image
                      source={{ uri: b.image }}
                      style={styles.bubbleImage}
                      resizeMode="cover"
                      accessibilityIgnoresInvertColors
                      testID={`bubble-photo-${b.id}`}
                    />
                  ) : null}
                  <Text
                    style={[
                      styles.bubbleText,
                      mine ? styles.bubbleTextMine : null,
                    ]}
                  >
                    {b.text}
                  </Text>
                </View>
                {!mine && b.final ? (
                  <Pressable
                    onPress={() => replay(b.text)}
                    accessibilityRole="button"
                    accessibilityLabel={t('voice.replay')}
                    style={styles.replay}
                    hitSlop={8}
                  >
                    <Icon
                      name="volume-up"
                      size={16}
                      color={colors.marigoldDeep}
                    />
                  </Pressable>
                ) : null}
              </Animated.View>,
              inventoryButtonAfter.has(b.id) && onOpenInventory ? (
                <Animated.View
                  key={`inventory-${inventoryButtonAfter.get(b.id)}`}
                  entering={FadeInDown.duration(260)}
                  layout={LinearTransition.duration(240)}
                  style={[styles.row, styles.rowTheirs]}
                >
                  <Pressable
                    onPress={onOpenInventory}
                    accessibilityRole="button"
                    accessibilityLabel={t('chat.openInventory')}
                    style={styles.inventoryButton}
                    testID="chat-open-inventory"
                  >
                    <Icon
                      name="package"
                      size={18}
                      color={colors.marigoldDeep}
                    />
                    <Text style={styles.inventoryButtonText}>
                      {t('chat.openInventory')}
                    </Text>
                    <Icon
                      name="arrow-right"
                      size={16}
                      color={colors.marigoldDeep}
                    />
                  </Pressable>
                </Animated.View>
              ) : null,
            ];
          })
        )}
        {partial ? (
          <View style={[styles.row, styles.rowMine]}>
            <View style={[styles.bubble, styles.bubblePartial]}>
              <Text style={styles.partial} testID="partial">
                {partial}
              </Text>
            </View>
          </View>
        ) : null}
        {waitingForReply && !partial ? <TypingBubble /> : null}
        {note ? (
          <Animated.View
            entering={FadeInDown.duration(300)}
            style={styles.cardSlot}
          >
            <NoteCard
              note={note}
              skus={skus}
              onChange={editNote}
              onRestock={() => void restockNote()}
              onOrder={orderNote}
              onClose={() => setNote(null)}
            />
          </Animated.View>
        ) : null}
        {draft ? (
          <Animated.View
            entering={FadeInDown.duration(300)}
            style={styles.cardSlot}
          >
            <ConfirmCard
              kind="draft"
              draft={draft}
              busy={confirmBusy}
              error={confirmError}
              onYes={yes}
              onNo={no}
            />
          </Animated.View>
        ) : sentOrders.length > 0 ? (
          <Animated.View
            entering={FadeInDown.duration(300)}
            style={styles.cardSlot}
          >
            <ConfirmCard
              kind="sent"
              orders={sentOrders}
              onClose={() => setClosedDraftId(sentDraftId)}
            />
          </Animated.View>
        ) : null}
      </ScrollView>

      <View style={styles.bottom}>
        {hint ? (
          <Text style={styles.hint} accessibilityRole="alert">
            {hint}
          </Text>
        ) : null}
        <MicButton
          state={micState}
          label={micLabel}
          onPress={onMic}
          size={draft ? touch.micFloating : touch.micHome}
        />
        <View style={styles.composer}>
          <Pressable
            onPress={() => setPhotoSheet(true)}
            accessibilityRole="button"
            accessibilityLabel={t('note.camera')}
            style={[styles.send, styles.sendIdle]}
            testID="note-camera"
          >
            <Icon name="camera" size={21} color={colors.ink} />
          </Pressable>
          <TextInput
            value={typed}
            onChangeText={setTyped}
            placeholder={t('voice.typeHere')}
            placeholderTextColor={colors.faint}
            accessibilityLabel={t('voice.typeInstead')}
            selectionColor={ACCENT}
            style={[
              styles.input,
              Platform.OS === 'web'
                ? ({ outlineStyle: 'none' } as object)
                : null,
            ]}
            returnKeyType="send"
            onSubmitEditing={() => {
              send(typed);
              setTyped('');
            }}
            testID="type-input"
          />
          <Pressable
            onPress={() => {
              send(typed);
              setTyped('');
            }}
            accessibilityRole="button"
            accessibilityLabel={t('voice.send')}
            style={[styles.send, typed.trim() ? null : styles.sendIdle]}
            testID="type-send"
          >
            <Icon
              name="send"
              size={20}
              color={typed.trim() ? colors.onAccent : colors.inkMuted}
              strokeWidth={2.6}
            />
          </Pressable>
        </View>
      </View>
      <PhotoSourceSheet
        visible={photoSheet}
        onPick={source => void readNote(source)}
        onClose={() => setPhotoSheet(false)}
      />
    </SafeAreaView>
  );
}

/**
 * For each question about the whole stock, the bubble that ends its turn (its
 * last reply, or the question itself until a reply comes) → the question's id.
 * The button keeps the question's id as its key, so it moves down as the reply
 * streams in instead of appearing twice.
 */
export function inventoryTurnEnds(bubbles: Bubble[]): Map<number, number> {
  const ends = new Map<number, number>();
  let question: number | null = null;
  bubbles.forEach((b, i) => {
    if (b.role === 'user') question = asksForInventory(b.text) ? b.id : null;
    const next = bubbles[i + 1];
    if (question !== null && (!next || next.role === 'user')) {
      ends.set(b.id, question);
    }
  });
  return ends;
}

/** Three dots that bob while Parchi works out a reply (gluestack Chat). */
function TypingDot({ index }: { index: number }) {
  const reduceMotion = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) {
      t.value = 0.6;
      return;
    }
    t.value = withDelay(
      index * 150,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 300 }),
          withTiming(0, { duration: 300 }),
          withTiming(0, { duration: 300 }),
        ),
        -1,
      ),
    );
  }, [index, t, reduceMotion]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.35 + t.value * 0.65,
    transform: [{ translateY: -3 * t.value }],
  }));
  return <Animated.View style={[styles.typingDot, style]} />;
}

function TypingBubble() {
  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      style={[styles.row, styles.rowTheirs]}
    >
      <View style={[styles.bubble, styles.bubbleTheirs, styles.typing]}>
        {[0, 1, 2].map(i => (
          <TypingDot key={i} index={i} />
        ))}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  flex: { flex: 1 },
  srOnly: { position: 'absolute', width: 1, height: 1, opacity: 0 },

  // Header (gluestack Chat bar)
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: space.lg,
    paddingRight: space.sm,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  headerWithMenu: { paddingLeft: space.xs, gap: space.sm },
  menuButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presence: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2.5,
    borderColor: colors.paper,
    backgroundColor: colors.online,
  },
  presenceOff: { backgroundColor: colors.faint },
  greeting: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: colors.ink,
  },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 1 },
  shop: {
    fontSize: 13.5,
    fontWeight: '500',
    color: colors.inkMuted,
    flexShrink: 1,
  },
  badge: {
    flexShrink: 0,
    fontSize: 11,
    fontWeight: '700',
    color: colors.marigoldDeep,
    backgroundColor: colors.wash,
    borderRadius: 9,
    paddingHorizontal: 7,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Thread
  thread: { paddingVertical: space.md, flexGrow: 1 },
  hero: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: screenPadding,
    paddingTop: space.xl,
    gap: space.md,
  },
  heroOrb: {
    width: 64,
    height: 64,
    borderRadius: 22,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
    ...accentShadow,
  },
  heroTitle: {
    ...type.title,
    color: colors.ink,
    textAlign: 'center',
    marginTop: space.sm,
  },
  chips: { alignSelf: 'stretch', gap: space.sm, marginTop: space.sm },
  row: {
    paddingHorizontal: 14,
    marginTop: space.sm,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '80%',
    borderRadius: radius.bubble,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  bubbleMine: { backgroundColor: colors.marigold, borderBottomRightRadius: 6 },
  bubbleTheirs: { backgroundColor: colors.bubble, borderBottomLeftRadius: 6 },
  bubblePartial: {
    backgroundColor: colors.wash,
    borderWidth: 1,
    borderColor: colors.marigold,
    borderStyle: 'dashed',
  },
  bubbleText: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.1,
    color: colors.ink,
  },
  bubbleTextMine: { color: colors.onAccent },
  bubbleImage: {
    width: 200,
    height: 150,
    borderRadius: 12,
    marginBottom: 6,
    backgroundColor: colors.wash,
  },
  partial: {
    fontSize: 17,
    lineHeight: 23,
    color: colors.inkSoft,
    fontStyle: 'italic',
  },
  replay: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.wash,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  typing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 38,
  },
  typingDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: colors.inkMuted,
  },
  cardSlot: { paddingHorizontal: 14, marginTop: space.md },
  inventoryButton: {
    minHeight: touch.min,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: 22,
    backgroundColor: colors.wash,
    borderWidth: 1,
    borderColor: colors.marigold,
  },
  inventoryButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.marigoldDeep,
  },

  // Bottom: mic + composer
  bottom: {
    paddingHorizontal: space.md,
    paddingBottom: space.sm,
    gap: space.xs,
    alignItems: 'center',
    borderTopColor: colors.rule,
    borderTopWidth: 1,
  },
  hint: {
    fontSize: 15,
    color: colors.danger,
    textAlign: 'center',
    marginTop: space.sm,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    gap: space.sm,
    marginTop: space.xs,
  },
  input: {
    flex: 1,
    minHeight: 48,
    borderRadius: 24,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.rule,
    paddingHorizontal: space.lg,
    fontSize: 16,
    color: colors.ink,
  },
  send: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendIdle: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.rule,
  },
});
