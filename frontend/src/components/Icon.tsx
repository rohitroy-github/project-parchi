/**
 * Lucide icons, as the gluestack patterns use. Screens ask for an icon by a
 * short name; this maps it to the Lucide glyph. Icons are decorative: the text
 * label next to them carries the meaning, so they're hidden from screen readers.
 */
import React from 'react';
import { View } from 'react-native';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AudioLines,
  Banknote,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Eye,
  EyeOff,
  Image as ImageIcon,
  LogOut,
  Menu,
  Mic,
  Minus,
  MessageCircle,
  Package,
  Pencil,
  Phone,
  Plus,
  ReceiptText,
  Search,
  Sparkles,
  Square,
  Store,
  Trash2,
  TriangleAlert,
  Truck,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from 'lucide-react-native';
import { colors } from '../theme';

const ICONS = {
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  'check-circle': CircleCheck,
  'chevron-right': ChevronRight,
  'done-all': CheckCheck,
  'expand-more': ChevronDown,
  'local-shipping': Truck,
  'record-voice-over': Sparkles,
  'visibility-off': EyeOff,
  'volume-up': Volume2,
  'volume-off': VolumeX,
  camera: Camera,
  check: Check,
  close: X,
  error: CircleAlert,
  image: ImageIcon,
  logout: LogOut,
  menu: Menu,
  mic: Mic,
  minus: Minus,
  orders: ReceiptText,
  package: Package,
  message: MessageCircle,
  pencil: Pencil,
  phone: Phone,
  plus: Plus,
  search: Search,
  payments: Banknote,
  schedule: Clock,
  send: ArrowUp,
  stop: Square,
  storefront: Store,
  trash: Trash2,
  visibility: Eye,
  warning: TriangleAlert,
  wave: AudioLines,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export const iconSize = { default: 24, tab: 28, small: 18 } as const;

type Props = {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
};

export function Icon({
  name,
  size = iconSize.default,
  color = colors.ink,
  strokeWidth = 2.2,
}: Props) {
  const Glyph = ICONS[name];
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Glyph size={size} color={color} strokeWidth={strokeWidth} />
    </View>
  );
}
