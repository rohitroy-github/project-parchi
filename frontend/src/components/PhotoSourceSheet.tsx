/**
 * PhotoSourceSheet — bottom sheet for a photo: first what it is (a handwritten
 * list or a supplier bill), then take one now or pick one from the gallery.
 */
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { PhotoSource } from '../camera/notePhoto';
import { colors, overlay, radius, screenPadding, space, type } from '../theme';
import { BigButton } from './BigButton';

export type PhotoKind = 'note' | 'bill';

type Props = {
  visible: boolean;
  kind: PhotoKind;
  onKindChange: (kind: PhotoKind) => void;
  onPick: (source: PhotoSource) => void;
  onClose: () => void;
};

const KINDS: PhotoKind[] = ['note', 'bill'];

export function PhotoSourceSheet({
  visible,
  kind,
  onKindChange,
  onPick,
  onClose,
}: Props) {
  const { t } = useTranslation();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        />
        <View style={styles.sheet} accessibilityViewIsModal>
          <View style={styles.grabber} />
          <Text style={styles.title} accessibilityRole="header">
            {t('photo.title')}
          </Text>
          <View
            style={styles.kinds}
            accessibilityRole="radiogroup"
            accessibilityLabel={t('photo.title')}
          >
            {KINDS.map(k => {
              const selected = k === kind;
              return (
                <Pressable
                  key={k}
                  onPress={() => onKindChange(k)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected, checked: selected }}
                  style={[styles.kind, selected ? styles.kindOn : null]}
                  testID={`photo-kind-${k}`}
                >
                  <Text
                    style={[styles.kindText, selected ? styles.kindTextOn : null]}
                  >
                    {t(k === 'note' ? 'photo.kindNote' : 'photo.kindBill')}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.hint}>
            {t(kind === 'note' ? 'photo.noteHint' : 'photo.billHint')}
          </Text>
          <BigButton
            label={t('note.takePhoto')}
            icon="camera"
            onPress={() => onPick('camera')}
            testID="note-take-photo"
          />
          <BigButton
            label={t('note.fromGallery')}
            icon="image"
            variant="outline"
            onPress={() => onPick('library')}
            testID="note-from-gallery"
          />
          <BigButton
            label={t('common.close')}
            variant="outline"
            onPress={onClose}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: overlay },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    padding: screenPadding,
    paddingTop: space.md,
    gap: space.md,
  },
  kinds: { flexDirection: 'row', gap: space.sm },
  kind: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.field,
    borderWidth: 1.5,
    borderColor: colors.rule,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.sm,
  },
  kindOn: { borderColor: colors.ink, backgroundColor: colors.wash },
  kindText: { fontSize: 15, fontWeight: '600', color: colors.inkSoft },
  kindTextOn: { color: colors.ink, fontWeight: '700' },
  hint: { fontSize: 13.5, color: colors.inkSoft },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.rule,
    marginBottom: space.sm,
  },
  title: { ...type.title, color: colors.ink },
});
