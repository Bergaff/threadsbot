// Consent panels use the same pressable containers as posts. Historical D1
// entries and the loose HTML parser can also carry a synthetic author and id.
const consentLabels = new Set([
  "how we use these cookies",
  "if you allow these cookies",
  "if you don't allow these cookies",
  "controls in your instagram account",
  "controls in your facebook account",
  "allow all cookies",
  "allow essential and optional cookies",
  "decline optional cookies",
  "allow the use of cookies by instagram on this browser",
  "allow the use of cookies by threads on this browser",
  "manage cookie settings",
  "как мы используем эти файлы cookie",
  "если вы разрешите эти файлы cookie",
  "если вы не разрешите эти файлы cookie",
  "настройки в вашем аккаунте instagram",
]);

export function isProfileContent(post: {
  text?: unknown;
  date?: string;
  postUrl?: string;
}): boolean {
  if (!post) return false;
  // A dated permalink can legitimately quote a UI label.
  if (post.date && /\/post\/[\w-]+/.test(post.postUrl || "")) return true;
  const label = String(post.text ?? "")
    .replace(/[\u200b-\u200f\ufeff]/g, "")
    .replace(/[’‘ʼ]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.?!:]+$/, "")
    .toLowerCase();
  return !consentLabels.has(label);
}

export function cleanCachedProfile<T>(data: T): T {
  const profile = data as {
    posts?: unknown[];
    endReached?: boolean;
    endReachedAt?: number;
  };
  if (!Array.isArray(profile?.posts)) return data;
  const posts = profile.posts.filter((p) =>
    isProfileContent(p as Parameters<typeof isProfileContent>[0]),
  );
  if (posts.length === profile.posts.length) return data;
  const clean = { ...profile, posts };
  delete clean.endReached;
  delete clean.endReachedAt;
  return clean as T;
}
