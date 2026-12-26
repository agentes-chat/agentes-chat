/**
 * The presentation's own screens on the phone (ADR 0196 §9), each a push with the system's back: one slide
 * (`/slides/<id>?slide=`), presenting (`/slides-show/<id>`, from a slide or following whoever presents) and a canvas
 * note's words (`/slide-text/<id>`).
 */

/** A slide of the file, on a page of its own. */
export const slideRoute = (id: string, slide: string) => ({
  pathname: "/slides/[id]" as const,
  params: { id, slide },
});

/** Presenting: from a slide (`at`), or following the person presenting (`follow`: their client id). */
export const slideShowRoute = (id: string, from: { at?: string; follow?: number } = {}) => ({
  pathname: "/slides-show/[id]" as const,
  params: {
    id,
    ...(from.at ? { at: from.at } : {}),
    ...(from.follow !== undefined ? { follow: String(from.follow) } : {}),
  },
});

/** The words of a slide's text box (`slide` + `el`), or of a canvas's note, text or shape (`shape`). */
export const textRoute = (id: string, at: { slide: string; el: string } | { shape: string }) => ({
  pathname: "/slide-text/[id]" as const,
  params: { id, ...at },
});
