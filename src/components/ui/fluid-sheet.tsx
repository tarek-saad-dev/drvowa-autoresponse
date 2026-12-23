"use client";

import { useCallback, useEffect, useRef, type ReactNode } from "react";

import {
  animateAppleSpring,
  projectMomentum,
  rubberband,
  type SpringHandle,
} from "@/components/ui/apple-spring";

type Sample = { pos: number; time: number };

/**
 * Apple-design interruptible drag-to-dismiss drawer/sheet.
 *
 * - Tracks 1:1 with pointer via setPointerCapture (no input lockouts).
 * - Progressive rubber-banding when dragged past the resting edge.
 * - Momentum projection on release (`projectMomentum`) + velocity handoff
 *   into a critically damped / slight-overshoot spring (`animateAppleSpring`).
 * - Can be grabbed mid-flight and redirected seamlessly from live position.
 */
export function FluidDrawer({
  open,
  side = "left",
  ariaLabel,
  className = "",
  onClose,
  children,
}: {
  open: boolean;
  side?: "left" | "right" | "bottom";
  ariaLabel: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const springRef = useRef<SpringHandle | null>(null);
  const posRef = useRef(0);
  const dragRef = useRef<{
    pointerId: number;
    startPointer: number;
    startPos: number;
    committed: boolean;
    samples: Sample[];
  } | null>(null);

  const applyTransform = useCallback(
    (offset: number) => {
      posRef.current = offset;
      const el = panelRef.current;
      if (el) {
        el.style.transform =
          side === "bottom"
            ? `translate3d(0, ${offset}px, 0)`
            : `translate3d(${offset}px, 0, 0)`;
      }
      const bd = backdropRef.current;
      if (bd && el) {
        const size = Math.max(1, side === "bottom" ? el.offsetHeight : el.offsetWidth);
        const progress = Math.min(1, Math.max(0, 1 - Math.abs(offset) / size));
        bd.style.opacity = String(progress);
      }
    },
    [side]
  );

  const getClosedOffset = useCallback(() => {
    const el = panelRef.current;
    const size = el ? (side === "bottom" ? el.offsetHeight : el.offsetWidth) : 340;
    if (side === "left") return -Math.max(size, 320);
    return Math.max(size, 320);
  }, [side]);

  useEffect(() => {
    if (!open) return;
    const startOffset = getClosedOffset();
    applyTransform(startOffset);
    springRef.current?.stop();
    springRef.current = animateAppleSpring(startOffset, 0, applyTransform, {
      dampingRatio: 1.0,
      response: 0.34,
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        springRef.current?.stop();
        const target = getClosedOffset();
        springRef.current = animateAppleSpring(posRef.current, target, applyTransform, {
          dampingRatio: 1.0,
          response: 0.28,
          onComplete: onClose,
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      springRef.current?.stop();
      window.removeEventListener("keydown", onKey);
    };
  }, [open, applyTransform, getClosedOffset, onClose]);

  const dismissWithSpring = useCallback(
    (velocity = 0) => {
      springRef.current?.stop();
      const target = getClosedOffset();
      springRef.current = animateAppleSpring(posRef.current, target, applyTransform, {
        dampingRatio: 1.0,
        response: 0.28,
        initialVelocity: velocity,
        onComplete: onClose,
      });
    },
    [applyTransform, getClosedOffset, onClose]
  );

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    // Do not hijack drag from text inputs or buttons unless user drags past hysteresis.
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [data-no-drag]")) return;

    const live = springRef.current?.stop();
    const startPos = live ? live.value : posRef.current;
    const pointer = side === "bottom" ? e.clientY : e.clientX;
    dragRef.current = {
      pointerId: e.pointerId,
      startPointer: pointer,
      startPos,
      committed: false,
      samples: [{ pos: pointer, time: performance.now() }],
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const pointer = side === "bottom" ? e.clientY : e.clientX;
    const delta = pointer - drag.startPointer;

    if (!drag.committed) {
      if (Math.abs(delta) < 10) return;
      drag.committed = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }

    const now = performance.now();
    drag.samples.push({ pos: pointer, time: now });
    while (drag.samples.length > 5) drag.samples.shift();

    const raw = drag.startPos + delta;
    const el = panelRef.current;
    const dim = Math.max(200, el ? (side === "bottom" ? el.offsetHeight : el.offsetWidth) : 340);

    // Rubber-band when pulling past the open rest position (0).
    let next = raw;
    if (side === "left" && raw > 0) {
      next = rubberband(raw, dim, 0.45);
    } else if ((side === "right" || side === "bottom") && raw < 0) {
      next = rubberband(raw, dim, 0.45);
    }
    applyTransform(next);
  };

  const finishDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (!drag.committed) return;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    // Compute release velocity (px/s) from recent pointer history.
    const samples = drag.samples;
    let velocity = 0;
    if (samples.length >= 2) {
      const first = samples[0]!;
      const last = samples[samples.length - 1]!;
      const dt = (last.time - first.time) / 1000;
      if (dt > 0.004) velocity = (last.pos - first.pos) / dt;
    }

    const el = panelRef.current;
    const dim = Math.max(240, el ? (side === "bottom" ? el.offsetHeight : el.offsetWidth) : 340);
    const projected = posRef.current + projectMomentum(velocity, 0.99);
    const shouldClose =
      side === "left"
        ? projected < -dim * 0.38
        : projected > dim * 0.38;

    if (shouldClose) {
      dismissWithSpring(velocity);
    } else {
      springRef.current = animateAppleSpring(posRef.current, 0, applyTransform, {
        dampingRatio: Math.abs(velocity) > 350 ? 0.85 : 1.0,
        response: 0.32,
        initialVelocity: velocity,
      });
    }
  };

  if (!open) return null;

  const positionClass =
    side === "bottom"
      ? "bottom-0 inset-x-0 rounded-t-3xl border-t"
      : side === "left"
        ? "bottom-0 left-0 top-0 border-r"
        : "bottom-0 right-0 top-0 border-l";

  return (
    <div className="fixed inset-0 z-50">
      <div
        ref={backdropRef}
        aria-hidden="true"
        className="absolute inset-0 bg-black/55 backdrop-blur-sm transition-opacity duration-150"
        onClick={() => dismissWithSpring(0)}
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        className={`drvo-chrome-sheet absolute z-10 flex flex-col border-border shadow-md will-change-transform ${positionClass} ${className}`}
      >
        {children}
      </aside>
    </div>
  );
}
