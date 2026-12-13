// Pictures attached in Ask broke. Pure: no server-only, so `node src/lib/pictures.test.ts` runs it.
// The bytes go to the model for one turn. They are not logged, and they are not kept unless a receipt is saved.

export type ChatImage = { mime: string; data: string }; // base64, no data: prefix

export const MAX_IMAGES = 4;
/** About 1.5 MB of base64. The browser downscales first; anything larger is dropped. */
export const MAX_IMAGE_B64 = 2_000_000;
const MIME = /^image\/(png|jpeg|webp|gif)$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Data URLs of PNG, JPEG, WebP or GIF, up to 4. HEIC is converted to JPEG in the browser before it is sent. */
export function parseImages(v: unknown): ChatImage[] {
  if (!Array.isArray(v)) return [];
  const out: ChatImage[] = [];
  for (const u of v) {
    const m = typeof u === "string" ? u.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/) : null;
    if (!m || m[2].length > MAX_IMAGE_B64 || m[2].length % 4 !== 0 || !B64.test(m[2])) continue;
    out.push({ mime: m[1], data: m[2] });
    if (out.length === MAX_IMAGES) break;
  }
  return out;
}

/** The same checks again, for images already parsed, before they are handed to a runner. */
export function jobImages(images: ChatImage[] | undefined): ChatImage[] {
  return (images ?? []).filter((i) => MIME.test(i.mime) && i.data.length <= MAX_IMAGE_B64 && i.data.length % 4 === 0 && B64.test(i.data)).slice(0, MAX_IMAGES);
}

export function imageExt(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return "img";
}

/** One Claude stream-json user message: the text, then the pictures. Tools stay off; this is not a file path. */
export function claudeImageInput(text: string, images: ChatImage[]): string {
  return JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "text", text },
        ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
      ],
    },
  }) + "\n";
}

export const PICTURE_LINE = "The newest message has a picture attached beside this text. Read the picture. If they want it filed, use a file block. broke asks before saving.";

/**
 * A sentence when this runner cannot take the picture, or null when it can.
 * helperSendsPictures: the connect script on their computer advertised picture support.
 */
export function pictureRefusal(o: { provider: string; helper: boolean; helperSendsPictures: boolean }): string | null {
  if (o.provider === "gemini") return "Gemini can't look at pictures in broke yet. Pick another model, or ask without the picture.";
  if (o.provider === "commandcode") return "Command Code can't look at pictures in broke yet. Pick another model, or ask without the picture.";
  if (o.helper && o.provider !== "claude" && o.provider !== "opencode") return "This model can't look at pictures from broke yet. Pick another model, or ask without the picture.";
  if (o.helper && !o.helperSendsPictures) return "Your computer's connect script can't send pictures yet. Open Connect your AI and run the command again.";
  return null;
}

/** A log line with long base64 runs removed, so a picture never lands in the log. */
export function briefError(e: unknown): string {
  const s = e instanceof Error ? e.message : "error";
  return s.replace(/[A-Za-z0-9+/]{40,}={0,2}/g, "[redacted]").slice(0, 200);
}
