import { AdminPageSkeleton } from "@/components/admin/admin-loading-skeleton";

/**
 * Instant loading state for admin navigations. Nested inside the admin
 * layout, so the header/navigation stay visible and interactive while the
 * page body streams in behind a content-shaped skeleton.
 */
export default function AdminLoading() {
  return <AdminPageSkeleton />;
}
