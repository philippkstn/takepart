import type { SlideType } from '@slides/shared';
import {
  Cloud,
  Coffee,
  FileDown,
  Image,
  Medal,
  QrCode,
  LayoutGrid,
  Lightbulb,
  ListChecks,
  ClipboardList,
  ListOrdered,
  MessageCircleQuestion,
  MessageSquareText,
  SlidersHorizontal,
  Star,
  StickyNote,
  TextCursorInput,
  Trophy,
  Type,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

export const SLIDE_ICONS: Record<SlideType, LucideIcon> = {
  content: Type,
  choice: ListChecks,
  open: MessageSquareText,
  scale: SlidersHorizontal,
  wordcloud: Cloud,
  ranking: ListOrdered,
  quiz: Trophy,
  brainstorm: Lightbulb,
  pinboard: StickyNote,
  feedback: Star,
  qa: MessageCircleQuestion,
  sentence: TextCursorInput,
  board: LayoutGrid,
  teams: UsersRound,
  tasks: ClipboardList,
  pause: Coffee,
  download: FileDown,
  join: QrCode,
  podium: Medal,
  image: Image,
};

export function SlideIcon({ type, size = 18 }: { type: SlideType; size?: number }) {
  const Icon = SLIDE_ICONS[type];
  return <Icon size={size} aria-hidden />;
}
