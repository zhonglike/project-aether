// Original SVG icon set (R-N8): drawn for Aether, no emoji, no external assets.
import type { CSSProperties } from 'react';

export type IconName =
  | 'plus' | 'trash' | 'undo' | 'redo' | 'save' | 'folder' | 'cube' | 'light' | 'camera'
  | 'settings' | 'search' | 'chevronRight' | 'chevronDown' | 'x' | 'check' | 'play' | 'pause'
  | 'eye' | 'eyeOff' | 'lock' | 'unlock' | 'copy' | 'move' | 'rotate' | 'scale' | 'globe'
  | 'sun' | 'moon' | 'layers' | 'image' | 'sound' | 'script' | 'terrain' | 'box' | 'warning';

const PATHS: Record<IconName, string> = {
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v6m4-6v6',
  undo: 'M9 14 4 9l5-5M4 9h9a7 7 0 0 1 0 14h-3',
  redo: 'm15 14 5-5-5-5M20 9h-9a7 7 0 0 0 0 14h3',
  save: 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 21v-7h8v7',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  cube: 'M12 2 21 7v10l-9 5-9-5V7zM12 22V12M3 7l9 5 9-5',
  light: 'M9 18h6M10 21h4M12 3a6 6 0 0 1 4 10.5c-.7.6-1 1.3-1 2.5H9c0-1.2-.3-1.9-1-2.5A6 6 0 0 1 12 3z',
  camera: 'M4 8h3l2-2h6l2 2h3v11H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-3.8-3.8',
  chevronRight: 'm9 5 7 7-7 7',
  chevronDown: 'm5 9 7 7 7-7',
  x: 'M6 6l12 12M18 6 6 18',
  check: 'm4 12.5 5 5L20 6.5',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 4h4v16H7zM13 4h4v16h-4z',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M4 4l16 16M9.9 5.2A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.3 3.9M6.6 7.3A16.9 16.9 0 0 0 2 12s3.5 7 10 7c1.2 0 2.3-.2 3.3-.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5zM12 16v2',
  unlock: 'M7 11V8a5 5 0 0 1 9.9-1M5 11h14v10H5zM12 16v2',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  move: 'M12 3v18M3 12h18M12 3 9 6m3-3 3 3M12 21l-3-3m3 3 3-3M3 12l3-3M3 12l3 3M21 12l-3-3m3 3-3 3',
  rotate: 'M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5',
  scale: 'M4 4h7v7H4zM13 13h7v7h-7zM11 4h9M4 20h9',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 13.5A8.5 8.5 0 1 1 10.5 4 6.8 6.8 0 0 0 20 13.5z',
  layers: 'm12 3 9 5-9 5-9-5zM3 13l9 5 9-5',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01',
  sound: 'M4 10v4h4l5 4V6l-5 4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  script: 'm8 6-5 6 5 6M16 6l5 6-5 6',
  terrain: 'M3 20 9 9l4 6 3-4 5 9z',
  box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  warning: 'M12 4 2.5 20h19zM12 10v4m0 3h.01',
};

export function Icon({ name, size = 16, style }: { name: IconName; size?: number; style?: CSSProperties }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
