import { BRAND_IMAGES } from "@/lib/brand/brand-images";

// Serves the cinematic brand scenes at /brand/*.jpg. The images are embedded
// as base64 (src/lib/brand/brand-images.ts) because the deployment pipeline
// ships text files only; identical copies live in public/brand/ for local dev.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  const encoded = BRAND_IMAGES[file];
  if (!encoded) {
    return new Response("Not found", { status: 404 });
  }
  const bytes = Buffer.from(encoded, "base64");
  return new Response(bytes, {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.length),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
