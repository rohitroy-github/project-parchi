/**
 * PhotoSourceSheet — bottom sheet for a photo of a handwritten list: take one
 * now or pick one from the gallery.
 */
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { PhotoSource } from '../camera/notePhoto';
import { colors, overlay, radius, screenPadding, space, type } from '../theme';
import { BigButton } from './BigButton';

type Props = {
  visible: boolean;
  onPick: (source: PhotoSource) => void;
  onClose: () => void;
};

export function PhotoSourceSheet({ visible, onPick, onClose }: Props) {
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
            {t('note.sourceTitle')}
          </Text>
          <Text style={styles.hint}>{t('photo.noteHint')}</Text>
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
