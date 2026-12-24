import { test } from 'node:test'
import assert from 'node:assert/strict'
import { confluencePageId, confluenceTitle, exportedPageId } from './confluenceLinks.ts'

test('confluencePageId finds the page id in the address forms Confluence writes', () => {
  for (const u of [
    'https://x.atlassian.net/wiki/spaces/KEY/pages/2583593030/%EC%83%81%EC%9C%84',
    'https://x.atlassian.net/wiki/spaces/KEY/pages/2583593030',
    'https://x.atlassian.net/wiki/spaces/KEY/pages/edit-v2/2583593030#heading',
    'https://wiki.example.com/pages/viewpage.action?pageId=2583593030&x=1',
    '/wiki/spaces/KEY/pages/2583593030/Title?focusedCommentId=1',
  ]) assert.equal(confluencePageId(u), '2583593030', u)
  for (const u of ['https://x.atlassian.net/browse/EK8S-3153', 'https://x.atlassian.net/wiki/people/123456', 'https://x.atlassian.net/wiki/spaces/KEY/folder/2583593030', '2583593030.html', 'https://example.com/'])
    assert.equal(confluencePageId(u), null, u)
})

test('confluenceTitle reads the page title of an old-site address', () => {
  assert.equal(confluenceTitle('https://x.atlassian.net/wiki/spaces/KEY/pages/2583593030/%EC%83%81%EC%9C%84+%EB%AC%B8%EC%84%9C?x=1#h'), '상위 문서')
  assert.equal(confluenceTitle('/wiki/spaces/KEY/pages/2583593030/A%2BB'), 'A+B')
  for (const u of ['https://x.atlassian.net/wiki/spaces/KEY/pages/2583593030', 'https://wiki.example.com/pages/viewpage.action?pageId=2583593030', 'https://example.com/pages/1/x', '/wiki/spaces/KEY/pages/2583593030/%E0%A4%A'])
    assert.equal(confluenceTitle(u), null, u)
})

test('exportedPageId reads the Confluence id of an imported document from either export format', () => {
  assert.equal(exportedPageId('space/Title_2583593030.html'), '2583593030')
  assert.equal(exportedPageId('2583593030.html'), '2583593030')
  assert.equal(exportedPageId('csv:98765'), '98765')
  for (const k of ['notes/readme.md', 'space/Title.html', 'csv:abc']) assert.equal(exportedPageId(k), null, k)
})
