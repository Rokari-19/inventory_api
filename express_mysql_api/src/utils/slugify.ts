/**
 * Matches Django's django.utils.text.slugify (ASCII mode):
 * Converts to lowercase, removes non-word/non-space/non-hyphen chars,
 * replaces whitespace/repeated hyphens with a single hyphen, strips leading/trailing hyphens.
 */
export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[-\s]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}
