/**
 * Slider — after the gluestack Slider (track, filled track, thumb; 8 dp track).
 * Drag the thumb or tap anywhere on the track. Built on the touch responder so it
 * needs no extra package and works the same on phone and web. Screen readers
 * get an "adjustable" control: swipe up / down changes it by one step.
 */
import React, { useRef, useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { ACCENT, colors } from '../theme';

const THUMB = 30;
const TRACK = 8;

type Props = {
  value: number;
  max: number;
  min?: number;
  step?: number;
  onChange(value: number): void;
  accessibilityLabel: string;
  /** What a screen reader says for the value, e.g. "120 kg". */
  valueText?: string;
  testID?: string;
};

export function Slider({
  value,
  max,
  min = 0,
  step = 1,
  onChange,
  accessibilityLabel,
  valueText,
  testID,
}: Props) {
  const [width, setWidth] = useState(0);
  // Where the drag started, on this View and on the screen.
  const start = useRef({ x: 0, pageX: 0 });

  const setFromX = (x: number) => {
    const track = Math.max(1, width - THUMB);
    const ratio = Math.min(1, Math.max(0, (x - THUMB / 2) / track));
    const next = Math.round((min + ratio * (max - min)) / step) * step;
    onChange(Math.min(max, Math.max(min, next)));
  };

  const range = Math.max(1, max - min);
  const ratio = Math.min(1, Math.max(0, (value - min) / range));
  const travel = Math.max(0, width - THUMB);

  const nudge = (dir: 1 | -1) =>
    onChange(Math.min(max, Math.max(min, value + dir * step)));

  return (
    <View
      style={styles.area}
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value, text: valueText }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e =>
        nudge(e.nativeEvent.actionName === 'increment' ? 1 : -1)
      }
      testID={testID}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      // Keep the drag even if the sheet's ScrollView would like to scroll.
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e: GestureResponderEvent) => {
        start.current = { x: e.nativeEvent.locationX, pageX: e.nativeEvent.pageX };
        setFromX(e.nativeEvent.locationX);
      }}
      onResponderMove={(e: GestureResponderEvent) =>
        setFromX(start.current.x + e.nativeEvent.pageX - start.current.pageX)
      }
    >
      {/* Children ignore touches so locationX is always measured on this View. */}
      <View pointerEvents="none" style={styles.track}>
        <View style={[styles.fill, { width: ratio * travel + THUMB / 2 }]} />
      </View>
      <View
        pointerEvents="none"
        style={[styles.thumb, { transform: [{ translateX: ratio * travel }] }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  area: { height: 48, justifyContent: 'center' },
  track: {
    marginHorizontal: THUMB / 2,
    height: TRACK,
    borderRadius: TRACK / 2,
    backgroundColor: colors.rule,
    overflow: 'hidden',
  },
  fill: {
    position: 'absolute',
    left: -THUMB / 2,
    top: 0,
    bottom: 0,
    backgroundColor: ACCENT,
    borderRadius: TRACK / 2,
  },
  thumb: {
    position: 'absolute',
    left: 0,
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: colors.card,
    borderWidth: 3,
    borderColor: ACCENT,
    shadowColor: ACCENT,
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
});
