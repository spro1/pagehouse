import { test } from 'node:test'
import assert from 'node:assert/strict'
import { confluencePageId } from './confluenceLinks.ts'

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
