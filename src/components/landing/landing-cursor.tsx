'use client';

import { useEffect, useRef } from 'react';

/** A lightweight trailing pointer detail for mouse and trackpad users. */
export function LandingCursor() {
  const cursorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const cursor = cursorRef.current;
    const finePointer = window.matchMedia('(pointer: fine)');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!cursor) return;

    const enabled = () => finePointer.matches && window.innerWidth >= 768 && !reduceMotion.matches;
    const syncAvailability = () => {
      if (enabled()) document.documentElement.classList.add('lp-cursor-enabled');
      else {
        document.documentElement.classList.remove('lp-cursor-enabled');
        cursor.style.opacity = '0';
      }
    };
    syncAvailability();

    let targetX = -100;
    let targetY = -100;
    let currentX = targetX;
    let currentY = targetY;
    let frame = 0;

    const animate = () => {
      currentX += (targetX - currentX) * 0.24;
      currentY += (targetY - currentY) * 0.24;
      cursor.style.transform = `translate3d(${currentX}px, ${currentY}px, 0) translate(-50%, -50%)`;
      if (Math.abs(targetX - currentX) + Math.abs(targetY - currentY) > 0.35) {
        frame = requestAnimationFrame(animate);
      } else {
        frame = 0;
      }
    };

    const onMove = (event: PointerEvent) => {
      if (!enabled() || event.pointerType === 'touch') {
        syncAvailability();
        return;
      }
      document.documentElement.classList.add('lp-cursor-enabled');
      targetX = event.clientX;
      targetY = event.clientY;
      cursor.style.opacity = '1';
      const interactive = event.target instanceof Element &&
        Boolean(event.target.closest('a, button, [role="button"], input, textarea, select'));
      cursor.dataset.active = String(interactive);
      if (!frame) frame = requestAnimationFrame(animate);
    };
    const onLeave = () => { cursor.style.opacity = '0'; };
    const onDown = () => { cursor.dataset.pressed = 'true'; };
    const onUp = () => { cursor.dataset.pressed = 'false'; };

    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    document.addEventListener('pointerdown', onDown, { passive: true });
    document.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('resize', syncAvailability);
    finePointer.addEventListener('change', syncAvailability);
    reduceMotion.addEventListener('change', syncAvailability);
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('pointerup', onUp);
      window.removeEventListener('resize', syncAvailability);
      finePointer.removeEventListener('change', syncAvailability);
      reduceMotion.removeEventListener('change', syncAvailability);
      document.documentElement.classList.remove('lp-cursor-enabled');
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div ref={cursorRef} className="lp-cursor" aria-hidden="true">
      <span className="lp-cursor-ring"><span className="lp-cursor-dot" /></span>
    </div>
  );
}
