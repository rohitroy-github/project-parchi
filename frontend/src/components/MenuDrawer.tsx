/**
 * MenuDrawer — after the gluestack Drawer: a panel slides in from the left
 * over a dimmed backdrop. Tap the backdrop, ✕ or the phone's back button to
 * close. Lists the app's pages (Bolo · Inventory · Orders · Quotes), the
 * language switch and Log out.
 */
import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import type { AppLanguage } from '../i18n/languages';
import { colors, overlay, radius, space, touch } from '../theme';
import { Icon, type IconName } from './Icon';
import { LanguageDropdown } from './LanguageDropdown';

export type MenuPage = 'home' | 'inventory' | 'orders' | 'quotes';

const PAGES: { page: MenuPage; icon: IconName }[] = [
  { page: 'home', icon: 'mic' },
  { page: 'inventory', icon: 'package' },
  { page: 'orders', icon: 'orders' },
  { page: 'quotes', icon: 'payments' },
];

const OPEN_MS = 240;
const CLOSE_MS = 200;

type Props = {
  open: boolean;
  current: MenuPage;
  shopName: string;
  language: AppLanguage;
  onLanguageChange(lang: AppLanguage): void;
  onNavigate(page: MenuPage): void;
  onClose(): void;
  onLogout(): void;
};

export function MenuDrawer({
  open,
  current,
  shopName,
  language,
  onLanguageChange,
  onNavigate,
  onClose,
  onLogout,
}: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const panelWidth = Math.min(320, Math.round(screenWidth * 0.84));
  const reduceMotion = useReducedMotion();

  // Stay on screen while the close animation plays.
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  if (!open && shown && reduceMotion) setShown(false);

  const progress = useSharedValue(0);
  useEffect(() => {
    if (open) {
      progress.set(
        reduceMotion
          ? 1
          : withTiming(1, { duration: OPEN_MS, easing: Easing.out(Easing.cubic) }),
      );
      return;
    }
    if (reduceMotion) {
      progress.set(0);
      return;
    }
    progress.set(withTiming(0, { duration: CLOSE_MS }));
    const timer = setTimeout(() => setShown(false), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, reduceMotion, progress]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const panelStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(progress.value, [0, 1], [-panelWidth, 0]) },
    ],
  }));

  const labels: Record<MenuPage, { title: string; hint: string }> = {
    home: { title: t('menu.home'), hint: t('menu.homeHint') },
    inventory: { title: t('menu.inventory'), hint: t('menu.inventoryHint') },
    orders: { title: t('menu.orders'), hint: t('menu.ordersHint') },
    quotes: { title: t('menu.quotes'), hint: t('menu.quotesHint') },
  };

  return (
    <Modal
      visible={shown}
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.root}>
        <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
          <Pressable
            style={[StyleSheet.absoluteFill, styles.backdrop]}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('menu.close')}
            testID="menu-backdrop"
          />
        </Animated.View>

        <Animated.View
          style={[
            styles.panel,
            {
              width: panelWidth,
              paddingTop: insets.top + space.lg,
              paddingBottom: insets.bottom + space.lg,
            },
            panelStyle,
          ]}
          accessibilityViewIsModal
          testID="menu-drawer"
        >
          <View style={styles.brandRow}>
            <View style={styles.brand}>
              <Icon name="mic" size={22} color={colors.highlight} strokeWidth={2.4} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.brandName}>{t('app.name')}</Text>
              <Text style={styles.shop} numberOfLines={1}>
                {shopName}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t('menu.close')}
              style={styles.closeButton}
              hitSlop={6}
            >
              <Icon name="close" size={22} color={colors.inkSoft} />
            </Pressable>
          </View>

          <View style={styles.items}>
            {PAGES.map(({ page, icon }) => {
              const active = page === current;
              return (
                <Pressable
                  key={page}
                  onPress={() => onNavigate(page)}
                  accessibilityRole="button"
                  accessibilityLabel={labels[page].title}
                  accessibilityHint={labels[page].hint}
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.item,
                    active ? styles.itemActive : null,
                    pressed && !active ? styles.itemPressed : null,
                  ]}
                  testID={`menu-${page}`}
                >
                  <View style={[styles.itemIcon, active ? styles.itemIconActive : null]}>
                    <Icon
                      name={icon}
                      size={20}
                      color={active ? colors.highlight : colors.ink}
                    />
                  </View>
                  <View style={styles.flex}>
                    <Text style={styles.itemTitle}>{labels[page].title}</Text>
                    <Text style={styles.itemHint}>{labels[page].hint}</Text>
                  </View>
                  {active ? <View style={styles.activeDot} /> : null}
                </Pressable>
              );
            })}
          </View>

          <LanguageDropdown value={language} onChange={onLanguageChange} />

          <Pressable
            onPress={onLogout}
            accessibilityRole="button"
            accessibilityLabel={t('auth.logout')}
            style={({ pressed }) => [styles.item, pressed ? styles.itemPressed : null]}
            testID="menu-logout"
          >
            <View style={styles.itemIcon}>
              <Icon name="logout" size={20} color={colors.inkSoft} />
            </View>
            <Text style={[styles.itemTitle, styles.logoutText]}>{t('auth.logout')}</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  backdrop: { backgroundColor: overlay },
  panel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.card,
    borderTopRightRadius: radius.sheet,
    borderBottomRightRadius: radius.sheet,
    paddingHorizontal: space.lg,
    gap: space.xl,
    shadowColor: colors.ink,
    shadowOpacity: 0.2,
    shadowRadius: 24,
    shadowOffset: { width: 6, height: 0 },
    elevation: 16,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  brand: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.marigold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandName: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.4,
    color: colors.ink,
  },
  shop: { fontSize: 13.5, color: colors.inkMuted },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  items: { flex: 1, gap: space.xs },
  item: {
    minHeight: touch.min + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    borderRadius: radius.field,
  },
  itemActive: { backgroundColor: colors.wash },
  itemPressed: { backgroundColor: colors.paper },
  itemIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.bubble,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemIconActive: { backgroundColor: colors.marigold },
  itemTitle: { fontSize: 17, fontWeight: '700', color: colors.ink },
  itemHint: { fontSize: 13, color: colors.inkMuted, marginTop: 1 },
  activeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.highlightDark,
  },
  logoutText: { color: colors.inkSoft, fontWeight: '600' },
});
