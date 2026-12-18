import { z } from "zod";

const label = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u, "Invalid display text");
const seconds = z.number().int().nonnegative().max(0xffffffff);

export const VideoResource = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    type: z.literal("video"),
    provider: z.literal("youtube"),
    videoId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
    title: label(160),
    instructor: label(100),
    startSeconds: seconds.optional(),
    endSeconds: seconds.optional(),
  })
  .refine((v) => v.endSeconds === undefined || v.endSeconds > (v.startSeconds ?? 0), {
    path: ["endSeconds"],
    message: "End must be after start",
  });
export type VideoResource = z.infer<typeof VideoResource>;

export function clipKey(v: VideoResource): string {
  return JSON.stringify([v.provider, v.videoId, v.startSeconds ?? 0, v.endSeconds ?? null]);
}

export const ObjectiveResources = z
  .array(VideoResource)
  .max(32)
  .superRefine((videos, ctx) => {
    const ids = new Set<string>();
    const clips = new Set<string>();
    videos.forEach((v, i) => {
      if (ids.has(v.id) || clips.has(clipKey(v))) {
        ctx.addIssue({ code: "custom", path: [i], message: "Duplicate resource ID or clip" });
      }
      ids.add(v.id);
      clips.add(clipKey(v));
    });
  });
