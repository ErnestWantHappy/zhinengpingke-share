<script setup lang="ts">
import {
  BookOpen,
  LayoutDashboard,
  FolderOpen,
  ChartNoAxesCombined,
  Users,
  Library,
  SlidersHorizontal,
  ShieldCheck,
  Mic,
  Upload,
  Plus,
  ArrowUpRight,
  ArrowLeft,
  Search,
  Bell,
  ChevronRight,
  FileText,
  Link,
  Pause,
  Square,
  Play,
  Download,
  Check,
  LogOut,
  Settings,
  RefreshCw,
  CircleAlert,
  Leaf,
} from "lucide-vue-next";
defineProps<{ name: string; size?: number }>();
const icons: any = {
  book: BookOpen,
  home: LayoutDashboard,
  folder: FolderOpen,
  chart: ChartNoAxesCombined,
  users: Users,
  library: Library,
  sliders: SlidersHorizontal,
  shield: ShieldCheck,
  mic: Mic,
  upload: Upload,
  plus: Plus,
  arrow: ArrowUpRight,
  back: ArrowLeft,
  search: Search,
  bell: Bell,
  next: ChevronRight,
  file: FileText,
  link: Link,
  pause: Pause,
  stop: Square,
  play: Play,
  download: Download,
  check: Check,
  logout: LogOut,
  settings: Settings,
  retry: RefreshCw,
  alert: CircleAlert,
  leaf: Leaf,
};
</script>
<template>
  <component
    :is="icons[name] || icons.file"
    :size="size || 20"
    :stroke-width="1.7"
    aria-hidden="true"
  />
</template>
