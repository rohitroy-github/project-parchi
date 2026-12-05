/**
 * "Naya account? Sign up karein" / "Pehle se account hai? Login karein" (SPEC A4),
 * styled as the gluestack Sign in footer: muted prompt, bold ink link.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, space, touch } from '../../theme';

type Props = {
  prompt: string;
  action: string;
  onPress: () => void;
  disabled?: boolean;
};

export function SwitchLink({ prompt, action, onPress, disabled }: Props) {
  return (
    <View style={styles.row}>
      <Text style={styles.prompt}>{prompt}</Text>
      <Pressable
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="link"
        accessibilityLabel={action}
        accessibilityState={{ disabled: Boolean(disabled) }}
        style={styles.link}
        hitSlop={8}
      >
        <Text style={styles.action}>{action}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    marginTop: space.sm,
  },
  prompt: { fontSize: 15, color: colors.inkMuted },
  link: { minHeight: touch.min, justifyContent: 'center' },
  action: { fontSize: 15, fontWeight: '700', color: colors.ink },
});
