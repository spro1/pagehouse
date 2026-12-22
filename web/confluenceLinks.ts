// Kept apart from importer.ts, which needs a browser, so that this can be tested on its own.

/** Confluence Cloud writes links between pages as full addresses on the old site, not as links to the exported files.
 *  The page id in them is also in the exported file's name ("Title_123456.html", or "123456.html" for a Korean title). */
export const confluencePageId = (url: string) =>
  url.match(/^(?:https?:\/\/[^/]+)?(?:\/wiki)?\/(?:spaces\/[^/]+\/pages\/(?:edit-v2\/)?|pages\/viewpage\.action\?pageId=)(\d{5,})(?![\d])/)?.[1] ?? null

/** The title an old-site address carries after the id ("/pages/123/Some+Title"): finds the imported page when a link
 *  was never rewritten (pages imported before the importer did that). */
export const confluenceTitle = (url: string) => {
  const m = confluencePageId(url) && url.match(/\/pages\/\d+\/([^/?#]+)/)
  try {
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null
  } catch {
    return null
  }
}

/** The Confluence id of an imported document, from its key: the HTML export's file name, or "csv:<id>" for a CSV export. */
export const exportedPageId = (key: string) => key.match(/^csv:(\d+)$|(?:^|[/_])(\d{5,})\.html?$/i)?.slice(1).find(Boolean) ?? null
