/** Compares a secret without telling by the time it takes how much of a guess was right. */
export function sameText(a, b) {
  const [x, y] = [a, b].map((text) => new TextEncoder().encode(text));
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}
