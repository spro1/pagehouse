import { Labels } from './Labels.tsx'
import { BG_COLORS, Toolbar } from './editor/Toolbar.tsx'
import { PageIcon } from './PageIcon.tsx'
import { useEffect, useRef, useState } from 'react'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { CellSelection } from '@tiptap/pm/tables'
import { NodeSelection } from '@tiptap/pm/state'
import { confluenceTitle } from './confluenceLinks.ts'
import { ApiError, api, ago, fullDate, toast, type User } from './api.ts'
import { Comments } from './Comments.tsx'
import { History } from './History.tsx'
import { RestrictionsModal } from './Restrictions.tsx'
import { t } from './i18n.ts'
import { Icon } from './icons.tsx'
import { toMarkdown } from '../server/markdown.ts'
import { safeHref } from '../server/html.ts'
import { CODE_LANGUAGES, extensions, type Live } from './editor/extensions.tsx'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import { Modal, confirmDialog, copyText } from './ui.tsx'

// Unsaved edits are mirrored to this browser until the server confirms the save,
// so a dropped connection, a closed tab or an edit conflict never loses typing.
type Draft = { base: number; title: string; doc: unknown; at: number }
const draftKey = (id: number) => `ph:draft:${id}`
function readDraft(id: number): Draft | null {
  try {
    return JSON.parse(localStorage.getItem(draftKey(id)) ?? 'null')
  } catch {
    return null
  }
}
function writeDraft(id: number, d: Draft) {
  try {
    localStorage.setItem(draftKey(id), JSON.stringify(d))
  } catch {}
}
function clearDraft(id: number) {
  try {
    localStorage.removeItem(draftKey(id))
  } catch {}
}

type Page = {
  id: number; title: string; doc: any; version: number; updatedAt: string; updatedBy: string
  createdAt: string; createdBy: string; space: { id: number; name: string }; ancestors: { id: number; title: string }[]
  access: 'edit' | 'view'; restricted: boolean; watching: boolean; labels: string[]; starred: boolean; icon: string | null
}

export function PageView({ id, me, onTitle, onDeleted }: { id: number; me: User; onTitle: (t: string) => void; onDeleted: () => void }) {
  const [page, setPage] = useState<Page | null>()
  // The page's live editing room; null when it can't be reached (an old proxy without WebSockets, say):
  // then the page saves the classic way, with a version check.
  const [live, setLive] = useState<Live | null>()
  useEffect(() => {
    setPage(undefined)
    setLive(undefined)
    // A slow answer for the page we already left must not land in this one's room.
    let gone = false
    api(`/api/pages/${id}`).then((p) => gone || setPage(p), () => gone || setPage(null))
    const doc = new Y.Doc()
    const provider = new WebsocketProvider(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/collab`, String(id), doc, { disableBc: true })
    let settled = false
    const giveUp = setTimeout(() => !settled && ((settled = true), provider.destroy(), setLive(null)), 4000)
    // The page was replaced outside the room while we were away: our copy can't be merged; reload instead
    // (anything typed meanwhile is in the local draft, offered after the reload).
    // 4403: our access to the page was taken away or cut to view; the reload then shows what is left.
    provider.on('connection-close', (e: CloseEvent | null) => (e?.code === 4409 || e?.code === 4403) && (provider.destroy(), location.reload()))
    provider.once('sync', () => {
      provider.params.epoch = String(doc.getMap('meta').get('epoch') ?? '')
      if (settled || gone) return
      settled = true
      clearTimeout(giveUp)
      setLive({ doc, provider, user: { name: me.name, color: `hsl(${(me.id * 137) % 360} 70% 45%)` } })
    })
    return () => ((gone = true), clearTimeout(giveUp), provider.destroy(), doc.destroy())
  }, [id])
  if (page === null)
    return (
      <div className="empty-state">
        <h2>{t('page.notFound')}</h2>
        <p className="muted">{t('page.notFound.sub')}</p>
        <a className="btn" href="#/">{t('page.goHome')}</a>
      </div>
    )
  return page && live !== undefined
    ? <LoadedPage key={page.id} page={page} live={live} me={me} onTitle={onTitle} onDeleted={onDeleted} />
    : <div className="loading" />
}

function LoadedPage({ page, live, me, onTitle, onDeleted }: { page: Page; live: Live | null; me: User; onTitle: (t: string) => void; onDeleted: () => void }) {
  const [title, setTitle] = useState(page.title)
  const [status, setStatus] = useState<{ text: string; kind?: 'error' | 'busy' }>({ text: '' })
  const [meta, setMeta] = useState({ updatedAt: page.updatedAt, updatedBy: page.updatedBy })
  const [panel, setPanel] = useState<'history' | null>(null)
  const [menu, setMenu] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [savingTpl, setSavingTpl] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false)
    addEventListener('mousedown', close)
    return () => removeEventListener('mousedown', close)
  }, [menu])
  const [restricted, setRestricted] = useState(page.restricted)
  const [watching, setWatching] = useState(page.watching)
  const canEdit = page.access === 'edit'
  const fileInput = useRef<HTMLInputElement>(null)
  const s = useRef({ version: page.version, title: page.title, dirty: false, saving: false, conflict: false, checkpoint: false, timer: 0, draftTimer: 0 })
  // A draft left from an earlier visit that differs from what the server has.
  const [draft, setDraft] = useState<Draft | null>(() => {
    const d = canEdit ? readDraft(page.id) : null
    if (!d) return null
    if (JSON.stringify(d.doc) === JSON.stringify(page.doc) && d.title === page.title) return clearDraft(page.id), null
    return d
  })

  const editor = useEditor({
    extensions: extensions(live ?? undefined),
    ...(!live && { content: page.doc }),
    editable: canEdit,
    // In a live room, edits arriving from others are not ours to save or keep as a draft.
    onUpdate: ({ transaction }) => !transaction.getMeta(ySyncPluginKey)?.isChangeOrigin && schedule(),
    editorProps: {
      handlePaste: (_v, e) => takeFiles(e.clipboardData?.files),
      // Dropped files go where they were dropped, not where the cursor happened to be.
      handleDrop: (view, e) => {
        const ev = e as DragEvent
        if (!ev.dataTransfer?.files?.length) return false
        ev.preventDefault()
        return takeFiles(ev.dataTransfer.files, view.posAtCoords({ left: ev.clientX, top: ev.clientY })?.pos)
      },
      // A click follows a link, as readers of an imported wiki expect. Alt-click places the cursor in it instead,
      // and a drag across it still selects. A DOM click rather than handleClick: a read-only page's links would
      // otherwise also open natively.
      handleDOMEvents: {
        click: (view, e) => {
          const a = (e.target as HTMLElement).closest('a[href]:not([href=""])') as HTMLAnchorElement | null
          // An empty href is a link the editor refused to render (javascript: and the like).
          const href = a?.getAttribute('href')
          const sel = view.state.selection
          if (!a || !href || e.altKey || (!sel.empty && !(sel instanceof NodeSelection)) || !safeHref(href)) return false
          e.preventDefault()
          followLink(href, a.href, e.metaKey || e.ctrlKey)
          return true
        },
      },
    },
  })

  // Uploads run one after another and each lands right after the previous one. The cursor always ends up
  // *after* the inserted content: leaving an image selected meant the next keystroke replaced (deleted) it.
  async function uploadAll(files: File[], at?: number) {
    if (!editor) return
    let pos = at ?? editor.state.selection.to
    for (const file of files) {
      setStatus({ text: t('page.uploading', { name: file.name }), kind: 'busy' })
      const form = new FormData()
      form.append('file', file)
      try {
        const a = await api(`/api/pages/${page.id}/attachments`, { body: form })
        pos = Math.min(pos, editor.state.doc.content.size)
        const content = /^image\/(png|jpeg|gif|webp)$/.test(a.mime)
          ? [{ type: 'image', attrs: { src: a.url, alt: a.name, title: a.name } }, { type: 'paragraph' }]
          : [{ type: 'text', text: `📎 ${a.name}`, marks: [{ type: 'link', attrs: { href: a.url } }] }, { type: 'text', text: ' ' }]
        editor.chain().insertContentAt(pos, content).focus().run()
        pos = editor.state.selection.to
      } catch (e: any) {
        setStatus({ text: '' })
        toast(t('page.uploadFailed', { msg: `${file.name}: ${e.message}` }))
      }
    }
  }
  function takeFiles(files?: FileList | null, at?: number) {
    if (!files?.length) return false
    void uploadAll([...files], at)
    return true
  }
  useEffect(() => {
    const dom = editor?.view.dom
    const pick = () => fileInput.current?.click()
    dom?.addEventListener('ph:pick-file', pick)
    return () => dom?.removeEventListener('ph:pick-file', pick)
  }, [editor])

  // Only while unsaved: a draft written after the save landed would be offered again on the next visit.
  function saveDraft() {
    clearTimeout(s.current.draftTimer)
    if (editor && s.current.dirty) writeDraft(page.id, { base: s.current.version, title: s.current.title, doc: editor.getJSON(), at: Date.now() })
  }
  function schedule() {
    s.current.dirty = true
    // Serializing the whole page on every keystroke is slow on long ones: the draft follows half a second behind.
    clearTimeout(s.current.draftTimer)
    s.current.draftTimer = window.setTimeout(saveDraft, 500)
    if (!s.current.conflict) setStatus({ text: t('page.saving'), kind: 'busy' })
    if (live) {
      // The room saves for us; a title change travels through the shared doc too.
      const yt = live.doc.getText('title')
      if (yt.toString() !== s.current.title) live.doc.transact(() => (yt.delete(0, yt.length), yt.insert(0, s.current.title)))
      if (s.current.checkpoint) live.doc.getMap('meta').set('checkpoint', true), (s.current.checkpoint = false)
      return
    }
    clearTimeout(s.current.timer)
    s.current.timer = window.setTimeout(flush, 800)
  }
  // Live room: the server reports each save in the shared "meta" map; others' title edits arrive in "title".
  useEffect(() => {
    if (!live) return
    const meta = live.doc.getMap('meta')
    const yt = live.doc.getText('title')
    const onMeta = () => {
      const v = meta.get('version') as number | undefined
      if (!v || v === s.current.version) return
      s.current.version = v
      s.current.dirty = false
      clearDraft(page.id)
      setMeta({ updatedAt: meta.get('updatedAt') as string, updatedBy: meta.get('updatedBy') as string })
      setStatus({ text: t('page.saved') })
    }
    const onTitleChange = (e: Y.YTextEvent) => {
      if (e.transaction.local) return
      const v = yt.toString()
      s.current.title = v
      setTitle(v)
      onTitle(v || t('common.untitled'))
    }
    const onStatus = ({ status: st }: { status: string }) =>
      st === 'connected' ? setStatus((x) => (x.kind === 'error' ? { text: '' } : x)) : setStatus({ text: t('page.offline'), kind: 'error' })
    meta.observe(onMeta)
    yt.observe(onTitleChange)
    live.provider.on('status', onStatus)
    return () => (meta.unobserve(onMeta), yt.unobserve(onTitleChange), live.provider.off('status', onStatus))
  }, [live])
  async function flush() {
    const st = s.current
    if (live) return
    if (st.saving || !st.dirty || st.conflict || !editor) return
    saveDraft() // before dirty is cleared: a save that fails or is cut off by closing the tab must leave the draft
    st.saving = true
    st.dirty = false
    try {
      const r = await api(`/api/pages/${page.id}`, {
        method: 'PUT',
        json: { title: st.title.trim() || t('common.untitled'), doc: editor.getJSON(), version: st.version, checkpoint: st.checkpoint },
      })
      st.version = r.version
      st.checkpoint = false
      // Only forget the local copy if nothing new was typed while this save was in flight.
      if (!st.dirty) clearDraft(page.id)
      setMeta({ updatedAt: r.updatedAt, updatedBy: me.name })
      setStatus({ text: t('page.saved') })
    } catch (e: any) {
      st.dirty = true
      st.conflict = e.status === 409
      // A network failure (not an HTTP error) means offline: the edits are already in the local draft.
      const offline = !(e instanceof ApiError)
      setStatus({ text: st.conflict ? t('page.conflict') : offline ? t('page.offline') : t('page.saveFailed', { msg: e.message }), kind: 'error' })
    } finally {
      st.saving = false
      if (st.dirty && !st.conflict) st.timer = window.setTimeout(flush, 3000)
    }
  }
  // Leaving the page with unsaved edits: save now rather than lose them.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => (saveDraft(), s.current.dirty && e.preventDefault())
    addEventListener('beforeunload', warn)
    return () => (removeEventListener('beforeunload', warn), saveDraft(), clearTimeout(s.current.timer), void flush())
  }, [editor])
  useEffect(() => {
    const retry = () => (clearTimeout(s.current.timer), flush())
    addEventListener('online', retry)
    return () => removeEventListener('online', retry)
  }, [editor])
  useEffect(() => {
    const save = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') (e.preventDefault(), clearTimeout(s.current.timer), flush())
    }
    addEventListener('keydown', save)
    return () => removeEventListener('keydown', save)
  }, [editor])

  const titleRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (canEdit && page.version === 1 && page.title === t('common.untitled')) titleRef.current?.select()
  }, [])

  if (!editor) return null

  return (
    <div className="page">
      <header className="page-bar">
        <nav className="crumbs" aria-label={t('page.breadcrumb')}>
          <span>{page.space.name}</span>
          {page.ancestors.map((a) => (
            <span key={a.id}>
              <i>/</i>
              <a href={`#/p/${a.id}`}>{a.title}</a>
            </span>
          ))}
        </nav>
        <span className={`save-status ${status.kind ?? ''}`} role="status">
          {status.kind === 'busy' && <span className="spinner" />}
          {status.text}
          {s.current.conflict && (
            <button className="link" onClick={() => location.reload()}>{t('page.reload')}</button>
          )}
        </span>
        {!canEdit && <span className="tag">{t('page.viewOnly')}</span>}
        <button
          className={`ghost ${restricted ? 'locked' : ''}`}
          title={restricted ? t('page.restricted.tip') : t('page.open.tip')}
          onClick={() => setSharing(true)}
        >
          <Icon name={restricted ? 'lock' : 'unlock'} />
          <span className="label">{restricted ? t('page.restricted') : t('page.access')}</span>
        </button>
        <button
          className="ghost"
          title={t('page.copyLink')}
          onClick={() => copyText(location.href, t('page.linkCopied'))}
        >
          <Icon name="link" />
          <span className="label">{t('page.copyLink')}</span>
        </button>
        <StarButton pageId={page.id} initial={page.starred} />
        <button className={`ghost ${watching ? 'on' : ''}`} aria-pressed={watching} title={watching ? t('page.watching.tip') : t('page.watch.tip')}
          onClick={() => api(`/api/pages/${page.id}/watch`, { method: 'PUT', json: { watching: !watching } }).then((r) => (setWatching(r.watching), toast(r.watching ? t('page.watch.on') : t('page.watch.off'))), (e) => toast(e.message))}>
          <Icon name="eye" />
          <span className="label">{watching ? t('page.watching') : t('page.watch')}</span>
        </button>
        <button className={`ghost ${panel === 'history' ? 'on' : ''}`} title={t('page.history')} onClick={() => setPanel(panel ? null : 'history')}>
          <Icon name="history" />
          <span className="label">{t('page.history')}</span>
        </button>
        <div className="menu-wrap" ref={menuRef}>
          <button className="ghost icon" aria-label={t('page.more')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <Icon name="more" />
          </button>
          {menu && (
            <div className="dropdown" role="menu">
              <div className="menu-label">{t('page.export')}</div>
              <button role="menuitem" onClick={() => (setMenu(false), savePdf(title))}>{t('page.print')}</button>
              <button role="menuitem" onClick={() => (setMenu(false), exportMarkdown(title, editor))}>{t('page.exportMd')}</button>
              <a role="menuitem" className="menu-link" href={`#/export?page=${page.id}`} onClick={() => setMenu(false)}>{t('export.pageMenu')}</a>
              <hr />
              <button role="menuitem" onClick={() => (setMenu(false), setSavingTpl(true))}>{t('tpl.save')}</button>
              {([false, true] as const).map((children) => (
                <button
                  key={String(children)}
                  role="menuitem"
                  onClick={() => {
                    setMenu(false)
                    api(`/api/pages/${page.id}/copy`, { method: 'POST', json: { title: t('page.copy.title', { title }), children } }).then((p) => {
                      dispatchEvent(new CustomEvent('ph:tree-changed'))
                      location.hash = `#/p/${p.id}`
                      toast(t('page.copied', { n: p.count }))
                    }, (e) => toast(e.message))
                  }}
                >
                  {t(children ? 'page.copyTree' : 'page.copy')}
                </button>
              ))}
              {canEdit && (
                <button role="menuitem" onClick={() => (setMenu(false), dispatchEvent(new CustomEvent('ph:import', { detail: { parentId: page.id, parentTitle: title } })))}>
                  {t('import.page')}
                </button>
              )}
              <hr />
              <button
                role="menuitem"
                className="danger"
                disabled={!canEdit}
                onClick={async () => {
                  setMenu(false)
                  if (!(await confirmDialog({ title: t('page.trash.title'), body: t('page.trash.body'), ok: t('page.toTrash'), danger: true }))) return
                  s.current.dirty = false
                  try {
                    await api(`/api/pages/${page.id}`, { method: 'DELETE' })
                  } catch (e: any) {
                    return toast(e.message)
                  }
                  onDeleted()
                  toast(t('page.trashed'), {
                    label: t('common.undo'),
                    run: () =>
                      api(`/api/pages/${page.id}/restore`, { method: 'POST' }).then(() => {
                        location.hash = `#/p/${page.id}`
                        dispatchEvent(new CustomEvent('ph:tree-changed'))
                      }),
                  })
                }}
              >
                {t('page.toTrash')}
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="page-body">
        <article className="doc-col">
          {canEdit && <Toolbar editor={editor} />}
          <PageIcon pageId={page.id} initial={page.icon} canEdit={canEdit} />
          <textarea
            className="title"
            rows={1}
            value={title}
            aria-label={t('page.title')}
            placeholder={t('common.untitled')}
            readOnly={!canEdit}
            ref={(el) => {
              titleRef.current = el
              if (el) (el.style.height = 'auto'), (el.style.height = `${el.scrollHeight}px`)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.preventDefault(), editor.commands.focus('start'))
            }}
            onChange={(e) => {
              const v = e.target.value.replace(/\n/g, '')
              setTitle(v)
              s.current.title = v
              onTitle(v || t('common.untitled'))
              schedule()
            }}
          />
          <div className="byline">
            <span>{t('page.createdBy', { name: page.createdBy })}</span>
            <span className="dot" />
            <span title={fullDate(meta.updatedAt)}>{t('page.updated', { name: meta.updatedBy, when: ago(meta.updatedAt) })}</span>
          </div>
          <Labels pageId={page.id} initial={page.labels} canEdit={canEdit} />
          {draft && (
            <div className="draft-banner" role="status">
              <Icon name="history" />
              <span className="grow">{t('draft.found', { when: ago(draft.at) })}</span>
              <button
                className="primary"
                onClick={() => {
                  editor.commands.setContent(draft.doc as any)
                  setTitle(draft.title)
                  s.current.title = draft.title
                  onTitle(draft.title)
                  s.current.checkpoint = true
                  setDraft(null)
                  schedule()
                  toast(t('draft.restored'))
                }}
              >
                {t('draft.restore')}
              </button>
              <button onClick={() => (clearDraft(page.id), setDraft(null))}>{t('draft.discard')}</button>
            </div>
          )}
          <TextMenu editor={editor} />
          <TableMenu editor={editor} />
          <CodeMenu editor={editor} />
          <EditorContent editor={editor} className="doc" onClick={(e) => {
            const id = (e.target as HTMLElement).closest('[data-comment]')?.getAttribute('data-comment')
            if (id) dispatchEvent(new CustomEvent('ph:show-comment', { detail: id }))
          }} />
          <input ref={fileInput} type="file" hidden multiple onChange={(e) => (takeFiles(e.target.files), (e.target.value = ''))} />
          <Comments pageId={page.id} me={me} editor={editor} />
        </article>
        {savingTpl && <SaveTemplateModal pageId={page.id} me={me} title={title} onClose={() => setSavingTpl(false)} />}
        {sharing && (
          <RestrictionsModal pageId={page.id} me={me} canEdit={canEdit} onClose={() => setSharing(false)} onSaved={setRestricted} />
        )}
        {panel === 'history' ? (
          <History pageId={page.id} editor={editor} canEdit={canEdit} onRestore={() => ((s.current.checkpoint = true), schedule(), setPanel(null))} onClose={() => setPanel(null)} />
        ) : (
          <Toc editor={editor} />
        )}
      </div>
    </div>
  )
}

function SaveTemplateModal({ pageId, me, title, onClose }: { pageId: number; me: User; title: string; onClose: () => void }) {
  const [name, setName] = useState(title)
  const [icon, setIcon] = useState('📄')
  const [global, setGlobal] = useState(false)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await api('/api/templates', { json: { pageId, name, icon, global } })
      toast(t('tpl.saved'))
      onClose()
    } catch (e: any) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={t('tpl.save')} onClose={onClose} onSubmit={(e) => (e.preventDefault(), save())} footer={
      <>
        <span className="note-text">{t('tpl.save.note')}</span>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
        <button className="primary" disabled={busy || !name.trim()}>{t('common.save')}</button>
      </>
    }>
      <div className="form">
        <div className="row">
          <label style={{ width: 80 }}>{t('tpl.icon')}<input value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={4} /></label>
          <label style={{ flex: 1 }}>{t('tpl.name')}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus /></label>
        </div>
        {me.role === 'admin' && (
          <label className="check"><input type="checkbox" checked={global} onChange={(e) => setGlobal(e.target.checked)} /> {t('tpl.global')}</label>
        )}
      </div>
    </Modal>
  )
}

function TextMenu({ editor }: { editor: Editor }) {
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'), code: e.isActive('code'),
      highlight: e.isActive('highlight'), link: e.isActive('link'),
    }),
  })
  const [linking, setLinking] = useState<string | null>(null)
  const c = () => editor.chain().focus()
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
  const btn = (label: string, tip: string, on: boolean, run: () => void) => (
    <button key={tip} title={tip} aria-label={tip} aria-pressed={on} className={on ? 'on' : ''} onMouseDown={(e) => (e.preventDefault(), run())}>
      {label}
    </button>
  )
  const applyLink = () => {
    const href = linking?.trim()
    if (href) c().extendMarkRange('link').setLink({ href: /^[a-z]+:|^[/#]/i.test(href) ? href : `https://${href}` }).run()
    else c().extendMarkRange('link').unsetLink().run()
    setLinking(null)
  }
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="textMenu"
      shouldShow={({ editor: e, state }) => e.isEditable && !state.selection.empty && !e.isActive('codeBlock') && !e.isActive('image') && !e.isActive('linkCard')}
      className="bubble"
    >
      {linking !== null ? (
        <form className="link-edit" onSubmit={(e) => (e.preventDefault(), applyLink())}>
          <input
            autoFocus
            value={linking}
            placeholder={t('fmt.linkPlaceholder')}
            aria-label={t('fmt.link')}
            onChange={(e) => setLinking(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setLinking(null), editor.commands.focus())}
          />
          <button type="submit" className="primary">{t('common.save')}</button>
          {st.link && (
            <button type="button" onClick={() => (c().extendMarkRange('link').unsetLink().run(), setLinking(null))}>{t('fmt.unlink')}</button>
          )}
        </form>
      ) : (
        <>
          {btn('B', `${t('fmt.bold')} (${mod}B)`, st.bold, () => c().toggleBold().run())}
          {btn('I', `${t('fmt.italic')} (${mod}I)`, st.italic, () => c().toggleItalic().run())}
          {btn('U', `${t('fmt.underline')} (${mod}U)`, st.underline, () => c().toggleUnderline().run())}
          {btn('S', t('fmt.strike'), st.strike, () => c().toggleStrike().run())}
          {btn('</>', t('fmt.code'), st.code, () => c().toggleCode().run())}
          {btn('🖍', t('fmt.highlight'), st.highlight, () => c().toggleHighlight().run())}
          <button title={t('fmt.link')} aria-label={t('fmt.link')} className={st.link ? 'on' : ''} onMouseDown={(e) => (e.preventDefault(), setLinking(editor.getAttributes('link').href ?? ''))}>
            <Icon name="link" size={14} />
          </button>
          {st.link && (
            <button title={t('fmt.openLink')} aria-label={t('fmt.openLink')} onMouseDown={(e) => {
              e.preventDefault()
              // The stored address, not the rendered one: pages saved before links were checked may still hold javascript: and the like.
              const href = editor.getAttributes('link').href
              if (safeHref(href)) window.open(href, '_blank', 'noopener')
            }}>
              {t('fmt.open')}
            </button>
          )}
          <button title={t('comments.inline')} aria-label={t('comments.inline')} onMouseDown={(e) => {
            e.preventDefault()
            const { from, to } = editor.state.selection
            dispatchEvent(new CustomEvent('ph:inline-comment', { detail: { from, to, quote: editor.state.doc.textBetween(from, to, ' ').slice(0, 2000) } }))
          }}>
            <Icon name="comment" size={14} />
          </button>
          <span className="sep" />
          {btn('H2', t('fmt.h2'), false, () => c().toggleHeading({ level: 2 }).run())}
          {btn('H3', t('fmt.h3'), false, () => c().toggleHeading({ level: 3 }).run())}
        </>
      )}
    </BubbleMenu>
  )
}

function TableMenu({ editor }: { editor: Editor }) {
  const c = () => editor.chain().focus()
  // Merging needs several selected cells; splitting needs a merged cell. Show what is possible right now.
  const can = useEditorState({
    editor,
    selector: ({ editor: e }) => ({ merge: e.can().mergeCells(), split: e.can().splitCell(), multi: e.state.selection instanceof CellSelection }),
  })
  const btn = (label: string, run: () => void, opts: { danger?: boolean; disabled?: boolean; title?: string } = {}) => (
    <button
      key={label}
      className={opts.danger ? 'danger' : ''}
      disabled={opts.disabled}
      title={opts.title}
      onMouseDown={(e) => (e.preventDefault(), !opts.disabled && run())}
    >
      {label}
    </button>
  )
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="tableMenu"
      shouldShow={({ editor: e, state }) => e.isEditable && e.isActive('table') && (state.selection.empty || state.selection instanceof CellSelection)}
      options={{ placement: 'bottom-start', offset: 8 }}
      getReferencedVirtualElement={() => {
        const { node } = editor.view.domAtPos(editor.state.selection.from)
        const table = (node instanceof Element ? node : node.parentElement)?.closest('table')
        return table ? { getBoundingClientRect: () => table.getBoundingClientRect() } : null
      }}
      className="bubble table-menu"
    >
      {btn(t('table.rowAbove'), () => c().addRowBefore().run())}
      {btn(t('table.rowBelow'), () => c().addRowAfter().run())}
      {btn(t('table.colLeft'), () => c().addColumnBefore().run())}
      {btn(t('table.colRight'), () => c().addColumnAfter().run())}
      <span className="sep" />
      {btn(t('table.mergeCells'), () => c().mergeCells().run(), { disabled: !can.merge, title: can.merge ? undefined : t('table.mergeHint') })}
      {can.split && btn(t('table.splitCell'), () => c().splitCell().run())}
      <span className="sep" />
      <span className="cell-colors" role="group" aria-label={t('table.color')}>
        {[null, ...BG_COLORS.map(([, v]) => v)].map((v) => (
          <button key={v ?? 'none'} type="button" className="swatch" title={v ? t('table.color') : t('color.none')} aria-label={v ? t('table.color') : t('color.none')}
            onMouseDown={(e) => (e.preventDefault(), c().setCellAttribute('background', v).run())}>
            <span style={{ background: v ?? undefined }} />
          </button>
        ))}
      </span>
      <span className="sep" />
      {btn(t('table.delRow'), () => c().deleteRow().run())}
      {btn(t('table.delCol'), () => c().deleteColumn().run())}
      {btn(t('table.header'), () => c().toggleHeaderRow().run())}
      {btn(t('table.delete'), () => c().deleteTable().run(), { danger: true })}
      {!can.multi && !can.split && <span className="table-hint">{t('table.mergeHint')}</span>}
    </BubbleMenu>
  )
}

function CodeMenu({ editor }: { editor: Editor }) {
  const lang = useEditorState({ editor, selector: ({ editor: e }) => (e.isActive('codeBlock') ? e.getAttributes('codeBlock').language ?? '' : null) })
  return (
    <BubbleMenu editor={editor} pluginKey="codeMenu" shouldShow={({ editor: e }) => e.isEditable && e.isActive('codeBlock')} options={{ placement: 'top-end' }} className="bubble">
      <select
        aria-label={t('code.language')}
        value={lang ?? ''}
        onChange={(e) => editor.chain().focus().updateAttributes('codeBlock', { language: e.target.value || null }).run()}
      >
        <option value="">{t('code.auto')}</option>
        {CODE_LANGUAGES.map((l) => (
          <option key={l} value={l}>{l}</option>
        ))}
      </select>
    </BubbleMenu>
  )
}

function Toc({ editor }: { editor: Editor }) {
  const headings = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const out: { level: number; text: string; pos: number }[] = []
      e.state.doc.descendants((n, pos) => {
        if (n.type.name === 'heading' && n.textContent.trim()) out.push({ level: n.attrs.level, text: n.textContent, pos })
        return n.type.name !== 'heading'
      })
      return out
    },
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  if (headings.length < 2) return <aside className="side-col" />
  const min = Math.min(...headings.map((h) => h.level))
  return (
    <aside className="side-col">
      <nav className="toc" aria-label={t('toc.title')}>
        <div className="side-title">{t('toc.title')}</div>
        {headings.map((h) => (
          <a
            key={h.pos}
            href="#"
            style={{ paddingLeft: (h.level - min) * 12 + 8 }}
            onClick={(e) => {
              e.preventDefault()
              const dom = editor.view.nodeDOM(h.pos) as HTMLElement | null
              dom?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }}
          >
            {h.text}
          </a>
        ))}
      </nav>
    </aside>
  )
}


/** Links to pages here open in place; ⌘/Ctrl-click and everything else open in a new tab. */
async function followLink(href: string, url: string, newTab: boolean) {
  const open = () => window.open(url, '_blank', 'noopener')
  if (newTab) return void open()
  if (href.startsWith('#/')) return void (location.hash = href)
  // A link still pointing at the old Confluence site goes to the page of that title, if it was imported.
  const title = confluenceTitle(href)
  if (!title) return void open()
  // shortcut: opening after the lookup can trip a strict popup blocker (Safari), rewrite such links in the stored pages if that bites
  const hit = await api(`/api/search?scope=title&limit=50&q=${encodeURIComponent(title)}`).then(
    (r) => r.results.find((p: { title: string }) => p.title.toLowerCase() === title.toLowerCase()),
    () => null,
  )
  if (hit) location.hash = `#/p/${hit.id}`
  else open()
}

// One page as a single .md file. Attachment links point back to this wiki; the ZIP export bundles the files instead.
/** The browser's print dialog, where "Save as PDF" keeps the page as rendered (diagrams, images, any script).
 *  The document title becomes the suggested file name. */
function savePdf(title: string) {
  const before = document.title
  document.title = title.replace(/[\\/:*?"<>|]/g, '_') || 'page'
  addEventListener('afterprint', () => (document.title = before), { once: true })
  print()
}

function exportMarkdown(title: string, editor: Editor) {
  const md = toMarkdown(title, editor.getJSON(), (u) => (u.startsWith('/') ? location.origin + u : u))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
  a.download = `${title.replace(/[\\/:*?"<>|]/g, '_') || 'page'}.md`
  a.click()
  URL.revokeObjectURL(a.href)
}

function StarButton({ pageId, initial }: { pageId: number; initial: boolean }) {
  const [on, setOn] = useState(initial)
  useEffect(() => setOn(initial), [pageId])
  return (
    <button className={`ghost icon star ${on ? 'starred' : ''}`} aria-pressed={on} title={t(on ? 'page.unstar' : 'page.star')} aria-label={t(on ? 'page.unstar' : 'page.star')}
      onClick={() => api(`/api/pages/${pageId}/star`, { method: 'PUT', json: { starred: !on } }).then((r) => (setOn(r.starred), dispatchEvent(new CustomEvent('ph:quick-changed'))), (e) => toast(e.message))}>
      <Icon name="star" />
    </button>
  )
}
