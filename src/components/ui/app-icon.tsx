import type { ReactNode, SVGProps } from "react";

/** Minimal consistent stroke-icon system for the existing app chrome.
 * Decorative only: every navigation target keeps its visible Arabic label.
 * No extra icon dependency or network font is needed.
 */
export type AppIconName =
  | "home"
  | "inbox"
  | "crm"
  | "campaigns"
  | "employee"
  | "settings"
  | "billing"
  | "integrations"
  | "admin"
  | "chevron"
  | "sun"
  | "moon"
  | "user"
  | "log-out"
  | "arrow-up-left"
  | "arrow-left"
  | "spark"
  | "alert"
  | "check"
  | "mic"
  | "arrow-up"
  | "scissors"
  | "heart-pulse"
  | "utensils"
  | "bag"
  | "wrench";

export function AppIcon({
  name,
  className,
  ...props
}: Omit<SVGProps<SVGSVGElement>, "children"> & { name: AppIconName }) {
  let content: ReactNode;
  switch (name) {
    case "home":
      content = <><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V10Z" /><path d="M9 21v-7h6v7" /></>;
      break;
    case "inbox":
      content = <><path d="M4 4h16v13H4z" /><path d="M4 13h5l2 3h2l2-3h5" /><path d="M4 20h16" /></>;
      break;
    case "crm":
      content = <><circle cx="9" cy="8" r="3.2" /><circle cx="16.5" cy="9.5" r="2.4" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><path d="M13.5 19a4 4 0 0 1 7 0" /></>;
      break;
    case "campaigns":
      content = <><path d="M4 5h11l5 7-5 7H4V5Z" /><path d="M8 9v6M11 9v6" /></>;
      break;
    case "employee":
      content = <><path d="M12 3 9.6 9.6 3 12l6.6 2.4L12 21l2.4-6.6L21 12l-6.6-2.4L12 3Z" /><path d="M19.5 3.5v4M17.5 5.5h4" /></>;
      break;
    case "settings":
      content = <><path d="M9.8 3h4.4l.6 2.1 1.7.8 2-.8 3.1 3.1-.9 1.9.8 1.8 2 .6v4.2l-2 .6-.8 1.7.9 1.9-3.1 3.1-2-.8-1.7.7-.6 2.1H9.8l-.6-2.1-1.7-.7-2 .8-3.1-3.1.9-1.9-.8-1.7-2-.6v-4.2l2-.6.8-1.8-.9-1.9 3.1-3.1 2 .8 1.7-.8L9.8 3Z" transform="translate(1 -1) scale(.92)" /><circle cx="12" cy="12" r="3" /></>;
      break;
    case "billing":
      content = <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>;
      break;
    case "integrations":
      content = <><rect x="2" y="7" width="7" height="10" rx="2" /><rect x="15" y="7" width="7" height="10" rx="2" /><path d="M9 12h6M6 7V4M18 7V4M6 20v-3M18 20v-3" /></>;
      break;
    case "admin":
      content = <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M8 7h8M8 12h8M8 17h5" /></>;
      break;
    case "chevron":
      content = <path d="m9 6 6 6-6 6" />;
      break;
    case "sun":
      content = <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>;
      break;
    case "moon":
      content = <path d="M20.7 13.2A9 9 0 0 1 10.8 3.3 9 9 0 1 0 20.7 13.2Z" />;
      break;
    case "user":
      content = <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>;
      break;
    case "arrow-up-left":
      // RTL forward/open direction; replaces the ↗ text glyph.
      content = <path d="M17 17 7 7M16 7H7v9" />;
      break;
    case "arrow-left":
      content = <path d="M19 12H5m6-6-6 6 6 6" />;
      break;
    case "spark":
      content = <path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3Z" />;
      break;
    case "alert":
      content = <><path d="M12 4 2.8 20h18.4L12 4Z" /><path d="M12 10v4.5M12 17.4v.1" /></>;
      break;
    case "arrow-up":
      content = <path d="M12 19V5m-6 6 6-6 6 6" />;
      break;
    case "scissors":
      content = <><circle cx="6" cy="6" r="2.6" /><circle cx="6" cy="18" r="2.6" /><path d="M8.2 7.8 20 19M8.2 16.2 20 5" /></>;
      break;
    case "heart-pulse":
      content = <><path d="M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8 3.8c0 5.7-8 10.7-8 10.7Z" /><path d="M6.5 12h3l1.5-2.5 2 4L14.5 12h3" /></>;
      break;
    case "utensils":
      content = <><path d="M7 3v7M4.5 3v4a2.5 2.5 0 0 0 5 0V3M7 10v11M17 3c-1.8 1.6-2.5 4-2.5 6.5 0 2 .9 3 2.5 3V21M17 3v9.5" /></>;
      break;
    case "bag":
      content = <><path d="M5 8h14l-1.2 12a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8Z" /><path d="M8.5 10V6.5a3.5 3.5 0 0 1 7 0V10" /></>;
      break;
    case "wrench":
      content = <path d="M14.7 6.3a4.2 4.2 0 0 0-5.6 5L4 16.4V20h3.6l5.1-5.1a4.2 4.2 0 0 0 5-5.6l-2.9 2.9-2.4-.7-.7-2.4 3-2.8Z" />;
      break;
    case "mic":
      content = <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>;
      break;
    case "check":
      content = <path d="m4.5 12.5 5 5 10-11" />;
      break;
    case "log-out":
      content = <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5M21 12H9" /></>;
      break;
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {content}
    </svg>
  );
}
