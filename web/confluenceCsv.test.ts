import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCsv } from './confluenceCsv.ts'

const bytes = (s: string) => new TextEncoder().encode(s)

test('parseCsv reads quoted fields with commas, doubled quotes and line breaks', () => {
  const csv = '﻿id,body,title\r\n1,"<p class=""a"">가, 나\n다</p>",한글\r\n\r\n2,,"x"\n3,"last'
  assert.deepEqual(parseCsv(bytes(csv)), [
    { id: '1', body: '<p class="a">가, 나\n다</p>', title: '한글' },
    { id: '2', body: '', title: 'x' },
    { id: '3', body: 'last', title: '' },
  ])
})

test('parseCsv keeps only the rows asked for', () => {
  const rows = parseCsv(bytes('id,type,body\n1,2,"a,b"\n2,0,old\n3,2,c\n'), (get) => get('type') === '2' && get('id') !== '3' && get('nope') === '')
  assert.deepEqual(rows, [{ id: '1', type: '2', body: 'a,b' }])
})
