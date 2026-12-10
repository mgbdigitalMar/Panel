import clsx from 'clsx';
import styles from './Avatar.module.scss';
import { useMemo, useState } from 'react';

// White initials read on all of them (4.5:1 or more)
const AVATAR_COLORS = [
  '#4F46E5', '#BE185D', '#0F766E', '#C2410C',
  '#7C3AED', '#B91C1C', '#047857', '#1D4ED8'
];

/**
 * Initials on a stable colour, or the person's photo when `src` loads.
 * A broken image falls back to the initials.
 */
export function Avatar({ initials, src, alt = '', size = 36, className }) {
  const [failed, setFailed] = useState(false);
  const bg = useMemo(() => {
    if (!initials) return AVATAR_COLORS[0];
    const code = initials.charCodeAt(0);
    return AVATAR_COLORS[code % AVATAR_COLORS.length];
  }, [initials]);

  const showImage = src && !failed;

  return (
    <div
      className={clsx(styles.avatar, className)}
      style={{
        width: size,
        height: size,
        backgroundColor: showImage ? 'var(--bg-3)' : bg,
        fontSize: size * 0.35,
      }}
    >
      {showImage
        ? <img src={src} alt={alt} className={styles.image} onError={() => setFailed(true)} />
        : initials}
    </div>
  );
}
