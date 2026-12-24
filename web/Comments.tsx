import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { api, ago, fullDate, listPeople, toast, type Person, type User } from './api.ts'
import { t } from './i18n.ts'
import { AutoTextarea, confirmDialog, Avatar } from './ui.tsx'

type Comment = { id: number; parentId: number | null; body: string; quote?: string | null; resolvedAt: string | null; createdAt: string; authorId: number; author: string }

type Pending = { quote: string; from: number; to: number }

export function Comments({ pageId, me, editor }: { pageId: number; me: User; editor: Editor }) {
  const [list, setList] = useState<Comment[]>([])
  const [showResolved, setShowResolved] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const start = (e: Event) => {
      setPending((e as CustomEvent<Pending>).detail)
      setTimeout(() => ref.current?.querySelector<HTMLElement>('.inline-composer textarea')?.focus(), 50)
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    // Clicking commented text in the page jumps to its thread.
    const jump = (e: Event) => {
      const el = document.getElementById(`comment-${(e as CustomEvent<string>).detail}`)
      if (el) (el.scrollIntoView({ behavior: 'smooth', block: 'center' }), el.classList.add('flash'), setTimeout(() => el.classList.remove('flash'), 1200))
    }
    addEventListener('ph:inline-comment', start)
    addEventListener('ph:show-comment', jump)
    return () => (removeEventListener('ph:inline-comment', start), removeEventListener('ph:show-comment', jump))
  }, [])
  const postInline = async (body: string) => {
    if (!pending) return
    const c = await api(`/api/pages/${pageId}/comments`, { json: { body, quote: pending.quote } })
    // Mark the range if it still holds the quoted text (the page may have changed while typing).
    const { from, to, quote } = pending
    if (to <= editor.state.doc.content.size && editor.state.doc.textBetween(from, to, ' ') === quote)
      editor.chain().setTextSelection({ from, to }).setMark('comment', { id: String(c.id) }).setTextSelection(to).run()
    setList((l) => [...l, c])
    setPending(null)
  }
  useEffect(() => {
    const load = () => api(`/api/pages/${pageId}/comments`).then(setList)
    load()
    addEventListener('ph:comments-changed', load)
    return () => removeEventListener('ph:comments-changed', load)
  }, [pageId])
  const post = async (body: string, parentId: number | null = null) => {
    const c = await api(`/api/pages/${pageId}/comments`, { json: { body, parentId } })
    setList((l) => [...l, c])
  }
  const top = list.filter((c) => !c.parentId)
  const open = top.filter((c) => !c.resolvedAt)
  const resolved = top.filter((c) => c.resolvedAt)
  const thread = (c: Comment) => (
    <div key={c.id} id={`comment-${c.id}`} className={`comment ${c.resolvedAt ? 'resolved' : ''}`}>
      {c.quote && (
        <button className="comment-quote" title={t('comments.showInPage')}
          onClick={() => document.querySelector(`.doc [data-comment="${c.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
          {c.quote}
        </button>
      )}
      <CommentBody c={c} me={me} onDelete={() => setList((l) => l.filter((x) => x.id !== c.id && x.parentId !== c.id))} />
      {list.filter((r) => r.parentId === c.id).map((r) => (
        <div key={r.id} className="reply">
          <CommentBody c={r} me={me} onDelete={() => setList((l) => l.filter((x) => x.id !== r.id))} />
        </div>
      ))}
      <div className="comment-actions">
        <Composer placeholder={t('comments.reply')} compact onSubmit={(b) => post(b, c.id)} />
        <button
          className="link"
          onClick={async () => {
            await api(`/api/comments/${c.id}`, { method: 'PATCH', json: { resolved: !c.resolvedAt } })
            setList((l) => l.map((x) => (x.id === c.id ? { ...x, resolvedAt: c.resolvedAt ? null : new Date().toISOString() } : x)))
          }}
        >
          {c.resolvedAt ? t('comments.reopen') : t('comments.resolve')}
        </button>
      </div>
    </div>
  )
  return (
    <section className="comments" aria-label={t('comments.title')} ref={ref}>
      {/* Only open inline comments are highlighted in the page; resolved and deleted ones fade out. */}
      <style>{open.filter((c) => c.quote).map((c) => `.doc [data-comment="${c.id}"]`).join(',') + '{background:var(--c-warning);border-bottom:2px solid var(--c-warning-line);cursor:pointer}'}</style>
      <h3>{t('comments.title')} {open.length > 0 && <span className="count">{open.length}</span>}</h3>
      {pending && (
        <div className="comment inline-composer">
          <div className="comment-quote">{pending.quote}</div>
          <Composer placeholder={t('comments.placeholder')} onSubmit={postInline} />
          <button className="link small" onClick={() => setPending(null)}>{t('common.cancel')}</button>
        </div>
      )}
      {open.map(thread)}
      <Composer placeholder={t('comments.placeholder')} onSubmit={(b) => post(b)} />
      {resolved.length > 0 && (
        <button className="link small" onClick={() => setShowResolved(!showResolved)}>
          {t(showResolved ? 'comments.hideResolved' : 'comments.showResolved', { n: resolved.length })}
        </button>
      )}
      {showResolved && resolved.map(thread)}
    </section>
  )
}

function CommentBody({ c, me, onDelete }: { c: Comment; me: User; onDelete: () => void }) {
  return (
    <>
      <div className="comment-head">
        <Avatar id={c.authorId} name={c.author} />
        <b>{c.author}</b>
        <span className="muted small" title={fullDate(c.createdAt)}>{ago(c.createdAt)}</span>
        {(c.authorId === me.id || me.role === 'admin') && (
          <button
            className="link small muted-link"
            onClick={async () => {
              if (!(await confirmDialog({ title: t('comments.delete.title'), body: t('comments.delete.body'), ok: t('common.delete'), danger: true }))) return
              try {
                await api(`/api/comments/${c.id}`, { method: 'DELETE' })
              } catch (e: any) {
                return toast(e.message)
              }
              onDelete()
              toast(t('comments.deleted'), {
                label: t('common.undo'),
                run: () => api(`/api/comments/${c.id}/restore`, { method: 'POST' }).then(() => dispatchEvent(new CustomEvent('ph:comments-changed'))),
              })
            }}
          >
            {t('common.delete')}
          </button>
        )}
      </div>
      <CommentText body={c.body} />
    </>
  )
}

// Comments store mentions as <@id>. While typing they read as "@Name"; they are converted when posting.
function Composer({ placeholder, compact, onSubmit }: { placeholder: string; compact?: boolean; onSubmit: (b: string) => Promise<void> }) {
  const [v, setV] = useState('')
  const [busy, setBusy] = useState(false)
  const [people, setPeople] = useState<Person[]>([])
  const [picked, setPicked] = useState<Person[]>([])
  const [query, setQuery] = useState<{ text: string; at: number } | null>(null)
  const [sel, setSel] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => void listPeople().then(setPeople), [])
  const matches = query ? people.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(query.text.toLowerCase())).slice(0, 6) : []

  const track = (value: string, caret: number) => {
    const m = value.slice(0, caret).match(/(^|\s)@([^\s@]{0,30})$/)
    setQuery(m ? { text: m[2], at: caret - m[2].length - 1 } : null)
    setSel(0)
  }
  const pick = (p: Person) => {
    if (!query) return
    const next = `${v.slice(0, query.at)}@${p.name} ${v.slice(query.at + 1 + query.text.length)}`
    setV(next)
    setPicked((l) => (l.some((x) => x.id === p.id) ? l : [...l, p]))
    setQuery(null)
    requestAnimationFrame(() => ref.current?.focus())
  }
  const submit = async () => {
    if (!v.trim() || busy) return
    // Longest names first so "@Kim Lee" is not taken for "@Kim".
    let body = v.trim()
    for (const p of [...picked].sort((a, b) => b.name.length - a.name.length)) body = body.split(`@${p.name}`).join(`<@${p.id}>`)
    setBusy(true)
    try {
      await onSubmit(body)
      setV('')
      setPicked([])
    } catch (e: any) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`composer ${compact ? 'compact' : ''}`}>
      <AutoTextarea
        ref={ref}
        value={v}
        rows={compact ? 1 : 2}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => (setV(e.target.value), track(e.target.value, e.target.selectionStart))}
        onKeyDown={(e) => {
          if (matches.length && query) {
            if (e.key === 'ArrowDown') return e.preventDefault(), setSel((s) => (s + 1) % matches.length)
            if (e.key === 'ArrowUp') return e.preventDefault(), setSel((s) => (s + matches.length - 1) % matches.length)
            if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), pick(matches[sel])
            if (e.key === 'Escape') return setQuery(null)
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
        }}
      />
      {query && matches.length > 0 && (
        <div className="slash-menu people-menu composer-mentions" role="listbox">
          {matches.map((p, i) => (
            <button key={p.id} role="option" aria-selected={i === sel} className={i === sel ? 'active' : ''} onMouseEnter={() => setSel(i)} onMouseDown={(e) => (e.preventDefault(), pick(p))}>
              <Avatar id={p.id} name={p.name} />
              <span><b>{p.name}</b><small>{p.email}</small></span>
            </button>
          ))}
        </div>
      )}
      {v.trim() && (
        <div className="composer-foot">
          <span className="muted small">{t('comments.hint')}</span>
          <button className="primary" disabled={busy} onClick={submit}>{t('comments.post')}</button>
        </div>
      )}
    </div>
  )
}

/** Comment text with <@id> mentions shown as name chips. */
function CommentText({ body }: { body: string }) {
  const [people, setPeople] = useState<Person[]>([])
  useEffect(() => void listPeople().then(setPeople), [])
  const parts = body.split(/<@(\d+)>/)
  return (
    <p className="comment-text">
      {parts.map((part, i) =>
        i % 2 ? <span key={i} className="mention-chip">@{people.find((p) => p.id === Number(part))?.name ?? '…'}</span> : part,
      )}
    </p>
  )
}
