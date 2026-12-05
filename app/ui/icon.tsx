import { Inline } from './elements';
export type IconName =
  | 'grip'
  | 'home'
  | 'users'
  | 'user'
  | 'workout'
  | 'calendar'
  | 'grid' | 'download' | 'chart'
  | 'history'
  | 'notes'
  | 'list-bullet'
  | 'list-number'
  | 'arrow-right'
  | 'arrow-up-right'
  | 'chevron-right'
  | 'chevron-left'
  | 'move-up'
  | 'move-down'
  | 'close'
  | 'plus'
  | 'check'
  | 'circle'
  | 'copy'
  | 'sun'
  | 'moon'
  | 'change'
  | 'edit'
  | 'minus'
  | 'help'
  | 'trash'
  | 'more'
  | 'success';

const iconFiles: Record<IconName, string> = {
  grip: 'icon-grip.svg',
  home: 'icon-home-reppy.svg',
  users: 'icon-users-list.svg',
  user: 'icon-user.svg',
  workout: 'icon-dumbbell-reppy.svg',
  calendar: 'icon-calendar-reppy.svg',
  grid: 'icon-grid.svg',
  download: 'icon-download.svg',
  chart: 'icon-chart.svg',
  history: 'icon-history.svg',
  notes: 'icon-notes.svg',
  'list-bullet': 'icon-list-bullet.svg',
  'list-number': 'icon-list-number.svg',
  'arrow-right': 'icon-arrow-right.svg',
  'arrow-up-right': 'icon-arrow-up-right.svg',
  'chevron-right': 'icon-chevron-right-reppy.svg',
  'chevron-left': 'icon-chevron-left-reppy.svg',
  'move-up': 'icon-move-up.svg',
  'move-down': 'icon-move-down.svg',
  close: 'icon-close-reppy.svg',
  plus: 'icon-plus.svg',
  check: 'icon-checkmark.svg',
  circle: 'icon-circle.svg',
  copy: 'icon-copy.svg',
  sun: 'icon-sun-reppy.svg',
  moon: 'icon-moon-reppy.svg',
  change: 'icon-change.svg',
  edit: 'icon-edit.svg',
  minus: 'icon-minus.svg',
  help: 'icon-help.svg',
  trash: 'icon-trash.svg',
  more: 'icon-more.svg',
  success: 'icon-success.svg',
};

export const iconAssetPaths = Object.values(iconFiles).map((file) => `icons/${file}`);

export default function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  const url = `url("icons/${iconFiles[name]}")`;
  const semanticClass = name.startsWith('chevron-') ? 'ui-chevron' : '';
  return (
    <Inline
      className={`ui-icon ${semanticClass} ${className}`.trim()}
      aria-hidden="true"
      style={{ WebkitMaskImage: url, maskImage: url }}
    />
  );
}
