import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { api, fullDate, shortDate, toast } from './api.ts'
import { t } from './i18n.ts'
import { Icon } from './icons.tsx'
import { toMarkdown } from '../server/markdown.ts'
import { Modal, confirmDialog } from './ui.tsx'
import { diffLines, type DiffLine } from './diff.ts'

export function History({ pageId, editor, canEdit, onRestore, onClose }: { pageId: number; editor: Editor; canEdit: boolean; onRestore: () => void; onClose: () => void }) {
  const [versions, setVersions] = useState<any[]>()
  const [comparing, setComparing] = useState<[any, any] | null>(null)
  useEffect(() => {
    api(`/api/pages/${pageId}/versions`).then(setVersions)
  }, [pageId])
  return (
    <aside className="side-col panel">
      <div className="side-title">
        {t('history.title')}
        <button className="ghost icon" aria-label={t('common.close')} onClick={onClose}><Icon name="x" size={14} /></button>
      </div>
      <p className="muted small">{t('history.note')}</p>
      <ol className="history-list">
      {versions?.map((v, i) => (
        <li key={v.id} className={`version ${i === 0 ? 'current' : ''}`}>
          <div>
            <b title={fullDate(v.createdAt)}>{shortDate(v.createdAt)}</b>
            {i === 0 && <span className="tag">{t('history.current')}</span>}
          </div>
          <div className="muted small">{v.author} · {v.title}</div>
          {versions[i + 1] && <button className="link" onClick={() => setComparing([versions[i + 1], v])}>{t('history.changes')}</button>}
          {i > 0 && canEdit && (
            <button
              className="link"
              onClick={async () => {
                if (!(await confirmDialog({ title: t('history.confirm.title'), body: t('history.confirm.body'), ok: t('history.restore') }))) return
                const old = await api(`/api/versions/${v.id}`)
                editor.commands.setContent(old.doc)
                onRestore()
                toast(t('history.restored'))
              }}
            >
              {t('history.restore')}
            </button>
          )}
        </li>
      ))}
      </ol>
      {versions && !versions.length && <p className="muted">{t('history.empty')}</p>}
      {comparing && <DiffModal older={comparing[0]} newer={comparing[1]} onClose={() => setComparing(null)} />}
    </aside>
  )
}

/** What one save changed, as a Markdown line diff. */
function DiffModal({ older, newer, onClose }: { older: any; newer: any; onClose: () => void }) {
  const [lines, setLines] = useState<DiffLine[]>()
  useEffect(() => {
    Promise.all([api(`/api/versions/${older.id}`), api(`/api/versions/${newer.id}`)]).then(([a, b]) => {
      const md = (v: any) => toMarkdown(v.title, v.doc).split('\n')
      setLines(diffLines(md(a), md(b)))
    })
  }, [older.id, newer.id])
  const changed = lines?.filter((l) => l.kind !== 'same').length ?? 0
  // Long unchanged stretches fold down to a few lines of context around each change.
  const shown = lines?.filter((l, i) => l.kind !== 'same' || lines.slice(Math.max(0, i - 2), i + 3).some((x) => x.kind !== 'same'))
  return (
    <Modal title={t('history.changes.title', { when: fullDate(newer.createdAt), name: newer.author })} onClose={onClose} size="wide"
      footer={<button onClick={onClose}>{t('common.close')}</button>}>
      {!lines ? <span className="spinner" /> : !changed ? <p className="muted">{t('history.changes.none')}</p> : (
        <pre className="diff">{shown!.map((l, i) => <div key={i} className={`diff-${l.kind}`}>{l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}{l.text || ' '}</div>)}</pre>
      )}
    </Modal>
  )
}
