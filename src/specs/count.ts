/** Conservative store character count: UTF-16 code units, so an emoji counts as 2. */
export function countChars(s: string): number {
  return s.length;
}
