/**
 * Apple WWDC "Designing Fluid Interfaces" physics primitives for the web.
 *
 * Uses Apple's two designer parameters — dampingRatio and response (seconds) —
 * rather than raw stiffness/damping coefficients, plus exact exponential-decay
 * momentum projection and progressive boundary rubber-banding.
 */

export type AppleSpringOptions = {
  /** 1.0 = critically damped (no bounce). ~0.8 = slight overshoot for flick/momentum. */
  dampingRatio?: number;
  /** How quickly the value reaches the target, in seconds (Apple defaults: 0.3–0.4). */
  response?: number;
  /** Initial velocity in units/sec (e.g. px/s) handed off from a pointer gesture. */
  initialVelocity?: number;
  /** Settle tolerance for position delta. */
  epsilon?: number;
  /** Settle tolerance for velocity (units/sec). */
  velocityEpsilon?: number;
};

/**
 * Apple's exact momentum projection function (WWDC 2018).
 * Projects where a gesture will come to rest from its release velocity (px/s).
 * decelerationRate: 0.998 (normal scroll) or 0.99 (snappier sheet/drawer).
 */
export function projectMomentum(initialVelocity: number, decelerationRate = 0.998): number {
  return ((initialVelocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

/**
 * Progressive boundary resistance (rubber-banding).
 * The further past the edge a user drags, the more the surface resists.
 */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  if (dimension <= 0) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/**
 * Computes one stable spring step using sub-stepped semi-implicit Euler integration.
 */
export function stepAppleSpring(
  value: number,
  target: number,
  velocity: number,
  dtSeconds: number,
  dampingRatio = 1.0,
  response = 0.35
): { value: number; velocity: number } {
  const safeResponse = Math.max(0.05, response);
  const omega = (2 * Math.PI) / safeResponse;
  const stiffness = omega * omega;
  const damping = 2 * dampingRatio * omega;

  const clampedDt = Math.min(Math.max(dtSeconds, 0.001), 0.05);
  const substeps = 4;
  const stepDt = clampedDt / substeps;

  let x = value;
  let v = velocity;
  for (let i = 0; i < substeps; i++) {
    const force = -stiffness * (x - target) - damping * v;
    v += force * stepDt;
    x += v * stepDt;
  }
  return { value: x, velocity: v };
}

export type SpringHandle = {
  /** Stops the animation immediately and returns the live presentation state. */
  stop: () => { value: number; velocity: number };
};

/**
 * Runs an interruptible requestAnimationFrame spring from a live presentation value.
 * Calling `stop()` lets a new gesture grab the element mid-flight without jumping.
 */
export function animateAppleSpring(
  from: number,
  to: number,
  onUpdate: (value: number) => void,
  options: AppleSpringOptions & { onComplete?: () => void } = {}
): SpringHandle {
  const {
    dampingRatio = 1.0,
    response = 0.35,
    initialVelocity = 0,
    epsilon = 0.5,
    velocityEpsilon = 5,
    onComplete,
  } = options;

  if (
    typeof window === "undefined" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    onUpdate(to);
    onComplete?.();
    return { stop: () => ({ value: to, velocity: 0 }) };
  }

  let current = from;
  let velocity = initialVelocity;
  let lastTime = performance.now();
  let rafId = 0;
  let stopped = false;

  const tick = (now: number) => {
    if (stopped) return;
    const dt = (now - lastTime) / 1000;
    lastTime = now;

    const next = stepAppleSpring(current, to, velocity, dt, dampingRatio, response);
    current = next.value;
    velocity = next.velocity;

    if (Math.abs(current - to) <= epsilon && Math.abs(velocity) <= velocityEpsilon) {
      current = to;
      velocity = 0;
      onUpdate(to);
      stopped = true;
      onComplete?.();
      return;
    }

    onUpdate(current);
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);

  return {
    stop: () => {
      if (!stopped) {
        stopped = true;
        window.cancelAnimationFrame(rafId);
      }
      return { value: current, velocity };
    },
  };
}
