// Kept apart from importer.ts, which needs a browser, so that this can be tested on its own.

/** Confluence Cloud writes links between pages as full addresses on the old site, not as links to the exported files.
 *  The page id in them is also in the exported file's name ("Title_123456.html", or "123456.html" for a Korean title). */
export const confluencePageId = (url: string) =>
  url.match(/^(?:https?:\/\/[^/]+)?(?:\/wiki)?\/(?:spaces\/[^/]+\/pages\/(?:edit-v2\/)?|pages\/viewpage\.action\?pageId=)(\d{5,})(?![\d])/)?.[1] ?? null
