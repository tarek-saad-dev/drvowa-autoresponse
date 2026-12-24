import { cn } from "@/lib/utils/cn";

/**
 * Brand stills extracted from the stickman film (neon-green robot employee
 * and white owner on charcoal). Decorative by default: the surrounding
 * Arabic copy carries the meaning, so alt stays empty unless a caller
 * passes a real description.
 */
export const BRAND_IMAGES = {
  welcomeHandshake: "/brand/welcome-handshake.jpg",
  employeeAtWork: "/brand/employee-at-work.jpg",
  employeeFirstDay: "/brand/employee-first-day.jpg",
  employeeNightShift: "/brand/employee-night-shift.jpg",
  ownerTeachesEmployee: "/brand/owner-teaches-employee.jpg",
  whatsappConnectQr: "/brand/whatsapp-connect-qr.jpg",
  logoOnDark: "/brand/logo-on-dark.png",
  logoOnLight: "/brand/logo-on-light.png",
} as const;

export type BrandImageName = keyof typeof BRAND_IMAGES;

export function BrandImage({
  name,
  alt = "",
  className,
  imgClassName,
  scene = false,
}: {
  name: BrandImageName;
  alt?: string;
  className?: string;
  imgClassName?: string;
  /**
   * Full-bleed hero scene: fills the nearest .drvo-scene section behind
   * its scrim (no frame, no radius). Pair with .drvo-hero-headline.
   */
  scene?: boolean;
}) {
  if (scene) {
    return (
      // Plain img: local decorative still, no optimizer needed.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={BRAND_IMAGES[name]}
        alt={alt}
        aria-hidden={alt ? undefined : true}
        loading="eager"
        decoding="async"
        className={cn("drvo-scene-img", imgClassName)}
      />
    );
  }
  return (
    <div className={cn("drvo-brand-frame shrink-0", className)} aria-hidden={alt ? undefined : true}>
      {/* Plain img: these are local decorative stills, no optimizer needed. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={BRAND_IMAGES[name]} alt={alt} loading="eager" decoding="async" className={imgClassName} />
    </div>
  );
}
