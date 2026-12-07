import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { setLanguage } from '../../src/i18n';
import { BigButton } from '../../src/components/BigButton';
import { TextField } from '../../src/components/TextField';
import { LanguageDropdown } from '../../src/components/LanguageDropdown';
import { GoogleButton } from '../../src/components/GoogleButton';
import { colors, radius, touch } from '../../src/theme';

const styleOf = (el: { props: { style?: unknown } }) =>
  StyleSheet.flatten(el.props.style as never) ?? {};

type Node = ReturnType<typeof screen.getByText>;
/** The first host element inside `el` whose style sets `key` (the styled box). */
const styledInside = (el: Node, key: string): Record<string, unknown> => {
  const queue: unknown[] = [el];
  while (queue.length) {
    const n = queue.shift() as Node;
    if (n && typeof n === 'object') {
      if (key in styleOf(n)) return styleOf(n);
      queue.push(...((n.children as unknown[]) ?? []));
    }
  }
  return {};
};
/** The nearest ancestor of `el` whose style sets `key`. */
const styledAround = (el: Node, key: string) => {
  let n: Node | null = el.parent;
  while (n && !(key in styleOf(n))) n = n.parent;
  return n ? styleOf(n) : {};
};

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

describe('BigButton', () => {
  test('is a full-width 58 dp button with field corners that calls onPress', async () => {
    const onPress = jest.fn();
    await render(
      <BigButton label="Haan, bhej do" icon="check" onPress={onPress} />,
    );
    const button = screen.getByRole('button', { name: 'Haan, bhej do' });
    const s = styledInside(button, 'minHeight');
    expect(s.minHeight).toBe(touch.button);
    expect(s.borderRadius).toBe(radius.field);
    expect(styleOf(button).alignSelf).toBe('stretch');
    await fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['primary', colors.marigold, colors.onAccent],
    ['accent', colors.marigold, colors.onAccent],
    ['outline', colors.card, colors.ink],
  ] as const)('%s variant colours', async (variant, background, text) => {
    await render(
      <BigButton label="Label" variant={variant} onPress={() => {}} />,
    );
    expect(
      styledInside(screen.getByRole('button'), 'backgroundColor')
        .backgroundColor,
    ).toBe(background);
    expect(styleOf(screen.getByText('Label')).color).toBe(text);
  });

  test('outline has a rule border', async () => {
    await render(
      <BigButton label="Nahi" variant="outline" onPress={() => {}} />,
    );
    const s = styledInside(screen.getByRole('button'), 'borderColor');
    expect(s.borderColor).toBe(colors.rule);
    expect(s.borderWidth).toBeGreaterThanOrEqual(1.5);
  });

  test('loading shows a spinner, keeps the label, and ignores presses', async () => {
    const onPress = jest.fn();
    await render(<BigButton label="Account banao" loading onPress={onPress} />);
    const button = screen.getByRole('button', { name: 'Account banao' });
    expect(button.props.accessibilityState).toMatchObject({
      busy: true,
      disabled: true,
    });
    expect(screen.getByTestId('big-button-spinner')).toBeTruthy();
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  test('disabled ignores presses and says so', async () => {
    const onPress = jest.fn();
    await render(<BigButton label="Login karein" disabled onPress={onPress} />);
    const button = screen.getByRole('button');
    expect(button.props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('TextField', () => {
  test('shows its label and reports typing', async () => {
    const onChangeText = jest.fn();
    await render(
      <TextField label="Shahar" value="" onChangeText={onChangeText} />,
    );
    expect(screen.getByText('Shahar')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Shahar'), 'Kolkata');
    expect(onChangeText).toHaveBeenCalledWith('Kolkata');
    expect(
      styledAround(screen.getByLabelText('Shahar'), 'borderWidth').height,
    ).toBeGreaterThanOrEqual(touch.min);
  });

  test('shows the error under the field, announces it, and tints the border', async () => {
    await render(
      <TextField
        label="Email"
        value="abc"
        onChangeText={() => {}}
        error="Sahi email daaliye"
      />,
    );
    const alert = screen.getByRole('alert');
    // Regex: the icon's font glyph is part of the row's text content.
    expect(alert).toHaveTextContent(/Sahi email daaliye/);
    const input = screen.getByLabelText('Email');
    expect(input.props.accessibilityHint).toBe('Sahi email daaliye');
    expect(styledAround(input, 'borderWidth').borderColor).toBe(colors.danger);
  });

  test('no error → no alert', async () => {
    await render(<TextField label="Email" value="" onChangeText={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('secure fields toggle show / hide', async () => {
    await render(
      <TextField
        label="Password"
        value="secret1"
        onChangeText={() => {}}
        secure
      />,
    );
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
    await fireEvent.press(
      screen.getByRole('button', { name: 'Password dikhao' }),
    );
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
    expect(
      screen.getByRole('button', { name: 'Password chhupao' }),
    ).toBeTruthy();
  });

  test('a shown password is never capitalised or corrected by the keyboard', async () => {
    await render(
      <TextField
        label="Password"
        value="secret1"
        onChangeText={() => {}}
        secure
        autoCapitalize="sentences"
      />,
    );
    await fireEvent.press(
      screen.getByRole('button', { name: 'Password dikhao' }),
    );
    const input = screen.getByLabelText('Password');
    expect(input.props.autoCapitalize).toBe('none');
    expect(input.props.autoCorrect).toBe(false);
    expect(input.props.spellCheck).toBe(false);
  });

  test('optional mic button', async () => {
    const onMic = jest.fn();
    const { rerender } = await render(
      <TextField label="Dukaan ka naam" value="" onChangeText={() => {}} />,
    );
    expect(
      screen.queryByRole('button', { name: 'Bolne ke liye dabaiye' }),
    ).toBeNull();
    await rerender(
      <TextField
        label="Dukaan ka naam"
        value=""
        onChangeText={() => {}}
        mic={{ onPress: onMic }}
      />,
    );
    await fireEvent.press(
      screen.getByRole('button', { name: 'Bolne ke liye dabaiye' }),
    );
    expect(onMic).toHaveBeenCalledTimes(1);
  });
});

describe('LanguageDropdown', () => {
  test('shows the choice and picks a new language', async () => {
    const onChange = jest.fn();
    await render(<LanguageDropdown value="hinglish" onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: /Bhasha/ });
    expect(trigger).toHaveTextContent(/Hinglish/);

    await fireEvent.press(trigger);
    for (const name of ['Hinglish', 'हिंदी', 'English', 'বাংলা']) {
      expect(screen.getByRole('radio', { name })).toBeTruthy();
    }
    expect(
      screen.getByRole('radio', { name: 'Hinglish' }).props.accessibilityState,
    ).toMatchObject({
      checked: true,
    });

    await fireEvent.press(screen.getByRole('radio', { name: 'বাংলা' }));
    expect(onChange).toHaveBeenCalledWith('bn');
    expect(screen.queryByRole('radio', { name: 'বাংলা' })).toBeNull();
  });

  test('names stay in their own script when the UI language changes', async () => {
    await act(async () => {
      await setLanguage('en');
    });
    await render(<LanguageDropdown value="hi" onChange={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: /Language/ }));
    expect(screen.getByRole('radio', { name: 'हिंदी' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'বাংলা' })).toBeTruthy();
  });
});

describe('GoogleButton', () => {
  test('is an outline button with the translated label', async () => {
    const onPress = jest.fn();
    await render(<GoogleButton onPress={onPress} />);
    const button = screen.getByRole('button', {
      name: 'Google se login karein',
    });
    expect(styledInside(button, 'borderColor').borderColor).toBe(colors.rule);
    await fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  test('disabled ignores presses', async () => {
    const onPress = jest.fn();
    await render(<GoogleButton onPress={onPress} disabled />);
    await fireEvent.press(screen.getByRole('button'));
    expect(onPress).not.toHaveBeenCalled();
  });
});
