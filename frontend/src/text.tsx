type Text = { es: string; en: string };

/** User-facing text: Spanish first, then English in quotes. */
export const both = (es: string, en: string) => `${es} "${en}"`;

/** The same, with the English part set apart visually and for screen readers. */
export function Both({ es, en }: Text) {
  return <>{es} <span className="en" lang="en">"{en}"</span></>;
}
