/**
 * LanguageDropdown — a field-style button that opens a sheet of four big choices,
 * each written in its own script (SPEC §5.0, §5.9).
 */
import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  APP_LANGUAGES,
  LANGUAGE_NAMES,
  type AppLanguage,
} from '../i18n/languages';
import {
  colors,
  overlay,
  radius,
  screenPadding,
  space,
  touch,
  type,
} from '../theme';
import { BigButton } from './BigButton';
import { Icon } from './Icon';

type Props = {
  value: AppLanguage;
  onChange: (lang: AppLanguage) => void;
  /** Defaults to the translated "Bhasha" label. */
  label?: string;
};

export function LanguageDropdown({ value, onChange, label }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const title = label ?? t('field.language');

  const choose = (lang: AppLanguage) => {
    setOpen(false);
    onChange(lang);
  };

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${LANGUAGE_NAMES[value]}`}
        style={styles.trigger}
      >
        <View style={styles.flex}>
          <Text style={styles.label}>{title}</Text>
          <Text style={styles.value}>{LANGUAGE_NAMES[value]}</Text>
        </View>
        <Icon name="expand-more" size={20} color={colors.inkMuted} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet} accessibilityViewIsModal>
            <View style={styles.grabber} />
            <Text style={styles.sheetTitle} accessibilityRole="header">
              {t('language.label')}
            </Text>
            <View accessibilityRole="radiogroup">
              {APP_LANGUAGES.map(lang => {
                const selected = lang === value;
                return (
                  <Pressable
                    key={lang}
                    onPress={() => choose(lang)}
                    accessibilityRole="radio"
                    accessibilityLabel={LANGUAGE_NAMES[lang]}
                    accessibilityState={{ checked: selected }}
                    style={[
                      styles.option,
                      selected ? styles.optionSelected : null,
                    ]}
                  >
                    <Text style={styles.optionText}>
                      {LANGUAGE_NAMES[lang]}
                    </Text>
                    {selected ? (
                      <View style={styles.selectedTick}>
                        <Icon
                          name="check"
                          size={14}
                          color={colors.onAccent}
                          strokeWidth={3}
                        />
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
            <BigButton
              label={t('common.close')}
              icon="close"
              variant="outline"
              onPress={() => setOpen(false)}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch' },
  flex: { flex: 1 },
  label: { fontSize: 12.5, color: colors.inkMuted },
  trigger: {
    height: 60,
    backgroundColor: colors.card,
    borderColor: colors.rule,
    borderWidth: 1.5,
    borderRadius: radius.field,
    paddingHorizontal: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  value: { fontSize: 16, color: colors.ink, marginTop: 1 },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: overlay,
  },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    padding: screenPadding,
    paddingTop: space.md,
    gap: space.md,
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.rule,
    marginBottom: space.sm,
  },
  sheetTitle: { ...type.title, color: colors.ink },
  option: {
    minHeight: touch.min,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    borderRadius: radius.field,
    marginBottom: space.xs,
  },
  optionSelected: { backgroundColor: colors.wash },
  optionText: { fontSize: 18, fontWeight: '500', color: colors.ink },
  selectedTick: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
