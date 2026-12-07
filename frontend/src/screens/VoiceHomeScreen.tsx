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
import { BillCard, billMessage, type BillState } from '../components/BillCard';
import {
  PhotoSourceSheet,
  type PhotoKind,
} from '../components/PhotoSourceSheet';
import { Icon } from '../components/Icon';
import { MicButton, type MicState } from '../components/MicButton';
import { SuggestionChip } from '../components/SuggestionChip';
import {
  createRecognizer,
  type Recognizer,
  type RecognizerError,
} from '../voice/recognizer';
import { createSpeaker, type Speaker } from '../voice/speaker';

type Props = {
  /** Tests inject fakes; the app uses the phone's recognizer and voice. */
  recognizer?: Recognizer;
  speaker?: Speaker;
  /** Tests inject a fake; the app uses the camera / gallery. */
  pickPhoto?: PhotoPicker;
  /** Shows ☰ left of the shop icon; opens the menu (Inventory, Orders). */
  onOpenMenu?: () => void;
};

const CHIP_KEYS = ['chips.order', 'chips.attaQuery', 'chips.udhaar'] as const;

export function VoiceHomeScreen({
  recognizer: injectedRec,
  speaker: injectedSpk,
  pickPhoto = pickNotePhoto,
  onOpenMenu,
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
  const [photoKind, setPhotoKind] = useState<PhotoKind>('note');
  const [bill, setBill] = useState<BillState | null>(null);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const spoken = useRef(new Set<number>());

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
        actions.sendText(text);
      }),
      recognizer.onError(kind => {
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
    actions.sendText(clean);
  };

  // ---- photo of a supplier bill → the backend adds it to stock → what it added ----
  const scanBill = async (source: PhotoSource) => {
    setPhotoSheet(false);
    setHint(null);
    const photo = await pickPhoto(source);
    if (photo === 'denied') {
      setHint(t('note.permission'));
      return;
    }
    if (!photo) return;
    setNote(null);
    setBill({ status: 'reading', uri: photo.uri });
    try {
      const result = await actions.scanBill(photo);
      // Done: close the card and say what the bill added in the chat.
      setBill(null);
      actions.addReply(billMessage(result, t));
    } catch (error) {
      console.error('[Parchi] Could not scan the bill:', error);
      setBill({ status: 'error', uri: photo.uri });
    }
  };

  // ---- photo of a handwritten list → what it says → add to stock / order ----
  const readNote = async (source: PhotoSource) => {
    setPhotoSheet(false);
    setHint(null);
    const photo = await pickPhoto(source);
    if (photo === 'denied') {
      setHint(t('note.permission'));
      return;
    }
    if (!photo) return;
    setBill(null);
    setNote({ status: 'reading', uri: photo.uri });
    try {
      const result = await backend.rest.readNote(photo);
      setNote({
        status: 'ready',
        uri: photo.uri,
        noteId: result.note_id,
        items: result.items,
      });
    } catch {
      setNote({ status: 'error', uri: photo.uri });
    }
  };
  // Add to stock goes straight to the backend, which adds each list only once
  // (not through the agent, which could add it again item by item). Order asks
  // the agent with everything, so it can say which items no trader has.
  const restockNote = async () => {
    if (note?.status !== 'ready' || note.adding) return;
    const current = note;
    setNote({ ...current, adding: true, addFailed: false });
    try {
      const result = await actions.stockNote(current.noteId);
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

  // ---- speak each finished reply once (live voice plays Gemini's audio instead) ----
  const last: Bubble | undefined = state.bubbles[state.bubbles.length - 1];
  useEffect(() => {
    if (
      !liveVoice &&
      last &&
      last.role === 'assistant' &&
      last.final &&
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
  }, [state.bubbles.length, partial, state.draft, note, bill]);

  // Tap or voice "haan" both end in lastDispatchedDraftId, so both show the card.
  const sentDraftId =
    state.lastDispatchedDraftId !== closedDraftId
      ? state.lastDispatchedDraftId
      : null;

  const waitingForReply = last?.role === 'user';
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
            return (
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
              </Animated.View>
            );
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
              onRestock={() => void restockNote()}
              onOrder={orderNote}
              onClose={() => setNote(null)}
            />
          </Animated.View>
        ) : null}
        {bill ? (
          <Animated.View
            entering={FadeInDown.duration(300)}
            style={styles.cardSlot}
          >
            <BillCard bill={bill} onClose={() => setBill(null)} />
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
        kind={photoKind}
        onKindChange={setPhotoKind}
        onPick={source =>
          void (photoKind === 'bill' ? scanBill(source) : readNote(source))
        }
        onClose={() => setPhotoSheet(false)}
      />
    </SafeAreaView>
  );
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
