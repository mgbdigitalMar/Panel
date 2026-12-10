import { useEffect } from 'react';
import { useReducedMotionConfig } from 'motion/react';

/**
 * Whether to spare the movement: the system's preference, or «Reducir animaciones» in Ajustes
 * (App.tsx hands it to MotionConfig). Use this one instead of motion's own useReducedMotion, which
 * only knows the system's.
 */
export const useReducedMotion = () => Boolean(useReducedMotionConfig());

/** AutoAnimate lists: `enable` is the second value of useAutoAnimate. */
export function useListMotionSwitch(enable) {
  const reduce = useReducedMotion();
  useEffect(() => { if (reduce) enable(false); else enable(true); }, [reduce, enable]);
}
