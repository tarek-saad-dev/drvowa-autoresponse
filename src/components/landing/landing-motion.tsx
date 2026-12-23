"use client";

import { useEffect, useRef, type ReactNode } from "react";
import s from "./landing.module.css";

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

const sectionRevealSelector = [
  `.${s.promiseStrip} > .${s.container}`,
  `#how-it-works`,
  `#control`,
  `#pricing`,
  `#faq`,
  `.${s.finalCta}`,
].join(",");

/** Enhancement only: server-rendered content stays visible without JavaScript. */
export function LandingMotion({ children }: { children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const animations = new Set<Animation>();
    const seen = new WeakSet<Element>();
    let frame = 0;

    const runAnimation = (
      element: HTMLElement,
      keyframes: Keyframe[],
      options: KeyframeAnimationOptions,
    ) => {
      const animation = element.animate(keyframes, options);
      animations.add(animation);
      animation.onfinish = () => animations.delete(animation);
    };

    // Hero entrance choreography: Lead -> Support -> Decoration (fade only).
    const heroHeading = root.querySelector<HTMLElement>(`.${s.heroCopy} h1`);
    const heroParagraph = root.querySelector<HTMLElement>(`.${s.heroCopy} > p`);
    const heroActions = root.querySelector<HTMLElement>(`.${s.actions}`);
    const heroScene = root.querySelector<HTMLElement>(`.${s.scene}`);
    const heroBenefits = root.querySelector<HTMLElement>(`.${s.heroBenefits}`);

    if (!preference.matches) {
      if (heroHeading) {
        runAnimation(
          heroHeading,
          [
            { opacity: 0, transform: "translateY(14px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 480, delay: 0, easing: EASE_OUT, fill: "backwards" },
        );
      }
      for (const support of [heroParagraph, heroActions]) {
        if (!support) continue;
        runAnimation(
          support,
          [
            { opacity: 0, transform: "translateY(10px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 420, delay: 70, easing: EASE_OUT, fill: "backwards" },
        );
      }
      if (heroScene) {
        runAnimation(
          heroScene,
          [
            { opacity: 0, transform: "translateY(12px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 460, delay: 120, easing: EASE_OUT, fill: "backwards" },
        );
      }
      if (heroBenefits) {
        runAnimation(
          heroBenefits,
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: 340, delay: 160, easing: EASE_OUT, fill: "backwards" },
        );
      }
    }

    // One clean entrance per section container (no uniform child-by-child queue).
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          if (!(entry.target instanceof HTMLElement)) continue;
          if (preference.matches) {
            runAnimation(
              entry.target,
              [{ opacity: 0 }, { opacity: 1 }],
              { duration: 180, easing: "ease", fill: "backwards" },
            );
            continue;
          }
          runAnimation(
            entry.target,
            [
              { opacity: 0, transform: "translateY(14px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            { duration: 380, easing: EASE_OUT, fill: "backwards" },
          );
        }
      },
      { threshold: 0.08 },
    );
    const register = () =>
      root.querySelectorAll(sectionRevealSelector).forEach((element) => {
        if (!seen.has(element)) {
          seen.add(element);
          observer.observe(element);
        }
      });
    register();
    const mutations = new MutationObserver(register);
    mutations.observe(root, { childList: true, subtree: true });
    const scene = root.querySelector(`.${s.scene}`);
    const sceneObserver = new IntersectionObserver(([entry]) => {
      if (scene instanceof HTMLElement)
        scene.dataset.active = String(entry.isIntersecting);
    });
    if (scene) sceneObserver.observe(scene);

    const updateProgress = () => {
      frame = 0;
      const range = document.documentElement.scrollHeight - innerHeight;
      if (progressRef.current)
        progressRef.current.style.transform = `scaleX(${range > 0 ? Math.min(1, Math.max(0, scrollY / range)) : 0})`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(updateProgress);
    };
    const onPreference = () => {
      if (preference.matches) {
        animations.forEach((a) => a.cancel());
        animations.clear();
      }
    };
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>('a[href^="#"]')
          : null;
      if (!link) return;
      const id = link.getAttribute("href")?.slice(1);
      const target = id ? document.getElementById(id) : null;
      if (!target) return;
      event.preventDefault();
      root
        .querySelector<HTMLDetailsElement>(`.${s.mobileMenu}`)
        ?.removeAttribute("open");
      history.pushState(null, "", `#${id}`);
      // Focus the destination for keyboard users without a second scroll jump.
      if (!target.hasAttribute("tabindex")) {
        target.setAttribute("tabindex", "-1");
        target.addEventListener(
          "blur",
          () => target.removeAttribute("tabindex"),
          { once: true },
        );
      }
      target.focus({ preventScroll: true });
      target.scrollIntoView({
        behavior: preference.matches ? "instant" : "smooth",
        block: "start",
      });
    };
    const resize = new ResizeObserver(onScroll);
    resize.observe(root);
    root.addEventListener("click", onClick);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    preference.addEventListener("change", onPreference);
    updateProgress();
    return () => {
      observer.disconnect();
      sceneObserver.disconnect();
      mutations.disconnect();
      resize.disconnect();
      animations.forEach((a) => a.cancel());
      cancelAnimationFrame(frame);
      root.removeEventListener("click", onClick);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      preference.removeEventListener("change", onPreference);
      if (scene instanceof HTMLElement) delete scene.dataset.active;
    };
  }, []);

  return (
    <div className={s.page} ref={rootRef}>
      <div ref={progressRef} className={s.scrollProgress} aria-hidden="true" />
      {children}
    </div>
  );
}
