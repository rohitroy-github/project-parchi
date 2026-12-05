/**
 * SuggestionChip — a soft grey card row in the gluestack Chat style, with a
 * sparkle in an accent tile. Tapping one runs that example sentence
 * ("Aise boliye").
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { SPRING, colors, radius, space, touch } from '../theme';
import { Icon, iconSize, type IconName } from './Icon';

type Props = {
  label: string;
  onPress: () => void;
  icon?: IconName;
};

export function SuggestionChip({
  label,
  onPress,
  icon = 'record-voice-over',
}: Props) {
  const scale = useSharedValue(1);
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => scale.set(withSpring(0.97, SPRING))}
      onPressOut={() => scale.set(withSpring(1, SPRING))}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Animated.View style={[styles.chip, style]}>
        <View style={styles.tile}>
          <Icon name={icon} size={iconSize.small} color={colors.marigoldDeep} />
        </View>
        <Text style={styles.label}>{label}</Text>
        <Icon name="arrow-right" size={16} color={colors.faint} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'stretch',
    minHeight: touch.min + 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.card,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: radius.bubble,
  },
  tile: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: colors.wash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 16,
    lineHeight: 21,
    fontWeight: '500',
    color: colors.ink,
    flex: 1,
  },
});
