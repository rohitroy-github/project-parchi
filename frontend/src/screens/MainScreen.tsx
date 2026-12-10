/**
 * The signed-in app: voice home plus the pages in the ☰ menu (Inventory,
 * Orders → one order). The voice home stays mounted underneath, so the
 * conversation and any order card are still there when you come back.
 * The phone's back button goes order → orders → home.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useAuth } from '../auth/AuthProvider';
import { MenuDrawer, type MenuPage } from '../components/MenuDrawer';
import { getLanguage } from '../i18n';
import { useSession } from '../state/SessionProvider';
import type { ConfirmedOrder } from '../api/protocol';
import { mergeOrders, ordersFromInbox, sampleOrders } from '../state/shop';
import { colors } from '../theme';
import type { PhotoPicker } from '../camera/notePhoto';
import type { Recognizer } from '../voice/recognizer';
import type { Speaker } from '../voice/speaker';
import { InventoryScreen } from './inventory/InventoryScreen';
import { OrderDetailScreen } from './orders/OrderDetailScreen';
import { OrdersScreen } from './orders/OrdersScreen';
import { QuotesScreen } from './quotes/QuotesScreen';
import { VoiceHomeScreen } from './VoiceHomeScreen';

type Route = { name: MenuPage } | { name: 'order'; id: string };

type Props = {
  recognizer?: Recognizer;
  speaker?: Speaker;
  pickPhoto?: PhotoPicker;
};

export function MainScreen({ recognizer, speaker, pickPhoto }: Props) {
  const auth = useAuth();
  const { state, backend } = useSession();
  const live = backend.mode === 'live';
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [menuOpen, setMenuOpen] = useState(false);

  // Live: order history from GET /orders, reloaded after each new order.
  // Mock: orders placed in this session, then sample history.
  const [history, setHistory] = useState<ConfirmedOrder[]>([]);
  const [samples] = useState(sampleOrders);
  useEffect(() => {
    if (!live) return;
    let alive = true;
    backend.rest
      .listOrders()
      .then(response => {
        if (alive) setHistory(response.orders);
      })
      .catch(() => {}); // offline: keep what's on screen
    return () => {
      alive = false;
    };
  }, [live, backend, state.inbox.length]);
  const orders = useMemo(
    () =>
      live
        ? ordersFromInbox(mergeOrders(state.inbox, history), 1001)
        : [...ordersFromInbox(state.inbox), ...samples],
    [live, state.inbox, history, samples],
  );

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route.name === 'order') {
        setRoute({ name: 'orders' });
        return true;
      }
      if (route.name !== 'home') {
        setRoute({ name: 'home' });
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [route]);

  const page: MenuPage = route.name === 'order' ? 'orders' : route.name;
  const openMenu = () => setMenuOpen(true);
  const navigate = (next: MenuPage) => {
    setMenuOpen(false);
    setRoute({ name: next });
  };
  const logout = () => {
    setMenuOpen(false);
    void auth.signOut();
  };

  const covered = route.name !== 'home';
  const order =
    route.name === 'order' ? orders.find(o => o.id === route.id) : undefined;
  const shopName = auth.state.status === 'ready' ? auth.state.profile.shop_name : '';
  const language =
    auth.state.status === 'ready' ? auth.state.profile.preferred_language : getLanguage();

  return (
    <View style={styles.root}>
      <View
        style={styles.root}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      >
        <VoiceHomeScreen
          recognizer={recognizer}
          speaker={speaker}
          pickPhoto={pickPhoto}
          onOpenMenu={openMenu}
          onOpenInventory={() => navigate('inventory')}
        />
      </View>

      {covered ? (
        <Animated.View
          key={route.name === 'order' ? `order-${route.id}` : route.name}
          entering={FadeIn.duration(180)}
          style={[StyleSheet.absoluteFill, styles.page]}
        >
          {route.name === 'inventory' ? <InventoryScreen onOpenMenu={openMenu} /> : null}
          {route.name === 'quotes' ? (
            <QuotesScreen onOpenMenu={openMenu} recognizer={recognizer} />
          ) : null}
          {route.name === 'orders' ? (
            <OrdersScreen
              orders={orders}
              onOpenMenu={openMenu}
              onOpenOrder={id => setRoute({ name: 'order', id })}
            />
          ) : null}
          {route.name === 'order' && order ? (
            <OrderDetailScreen order={order} onBack={() => setRoute({ name: 'orders' })} />
          ) : null}
        </Animated.View>
      ) : null}

      <MenuDrawer
        open={menuOpen}
        current={page}
        shopName={shopName}
        language={language}
        onLanguageChange={lang => void auth.setPreferredLanguage(lang)}
        onNavigate={navigate}
        onClose={() => setMenuOpen(false)}
        onLogout={logout}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  page: { backgroundColor: colors.paper },
});
