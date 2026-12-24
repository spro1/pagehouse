import { useEffect, useState } from 'react'
import { api, listPrincipals, pkey, toast, type Principal, type User } from './api.ts'
import { PrincipalLabel } from './SpaceSettings.tsx'
import { t } from './i18n.ts'
import { Icon } from './icons.tsx'
import { Modal } from './ui.tsx'

type Entry = Principal & { level: 'view' | 'edit' }

export function RestrictionsModal({ pageId, me, canEdit, onClose, onSaved }: {
  pageId: number; me: User; canEdit: boolean; onClose: () => void; onSaved: (restricted: boolean) => void
}) {
  const [entries, setEntries] = useState<Entry[]>()
  const [inherited, setInherited] = useState<{ id: number; title: string }[]>([])
  const [users, setUsers] = useState<Principal[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api(`/api/pages/${pageId}/restrictions`).then((r) => (setEntries(r.entries), setInherited(r.inherited)))
    listPrincipals().then(setUsers)
  }, [pageId])

  const restricted = !!entries?.length
  const needle = q.trim().toLowerCase()
  const matches = needle
    ? users.filter((u) => !entries?.some((e) => pkey(e) === pkey(u)) && (u.name + ' ' + (u.email ?? '')).toLowerCase().includes(needle)).slice(0, 20)
    : []
  const add = (u: Principal) => (setEntries([...(entries ?? []), { ...u, level: 'view' }]), setQ(''))
  // Turning restriction on starts with yourself as editor, the same thing the server enforces.
  const restrictOn = () => !restricted && setEntries([{ userId: me.id, name: me.name, email: me.email, level: 'edit' }])
  const locked = (e: Entry) => e.userId === me.id && me.role !== 'admin'

  async function save() {
    if (!entries) return
    setBusy(true)
    try {
      const r = await api(`/api/pages/${pageId}/restrictions`, {
        method: 'PUT',
        json: { entries: entries.map(({ userId, groupId, level }) => (groupId ? { groupId, level } : { userId, level })) },
      })
      onSaved(r.restricted || inherited.length > 0)
      toast(r.restricted ? t('access.saved') : t('access.cleared'))
      dispatchEvent(new CustomEvent('ph:tree-changed'))
      onClose()
    } catch (err: any) {
      toast(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t('access.title')}
      onClose={onClose}
      footer={
        <>
          <span className="note-text">{canEdit ? t('access.adminNote') : t('access.viewOnlyNote')}</span>
          <button onClick={onClose}>{canEdit ? t('common.cancel') : t('common.close')}</button>
          {canEdit && <button className="primary" disabled={busy || !entries} onClick={save}>{t('common.save')}</button>}
        </>
      }
    >
      <div className="segmented" role="radiogroup" aria-label={t('access.title')}>
        <button role="radio" aria-checked={!restricted} className={!restricted ? 'on' : ''} disabled={!canEdit || !entries} onClick={() => setEntries([])}>
          <Icon name="unlock" size={14} /> {t('access.everyone')}
        </button>
        <button role="radio" aria-checked={restricted} className={restricted ? 'on' : ''} disabled={!canEdit || !entries} onClick={restrictOn}>
          <Icon name="lock" size={14} /> {t('access.selected')}
        </button>
      </div>
      <p className="segmented-hint">{restricted ? t('access.only.sub') : t('access.open.sub')}</p>

      <div className="access-area">
        {!entries ? (
          <div className="access-empty"><span className="spinner" /></div>
        ) : !restricted ? (
          <div className="access-empty">
            <Icon name="unlock" size={28} />
            <span>{t('access.openEmpty')}</span>
            {canEdit && <span className="small">{t('access.openEmpty.hint')}</span>}
          </div>
        ) : (
          <>
            {canEdit && (
              <label className="access-search">
                <Icon name="search" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && matches[0] && (e.preventDefault(), add(matches[0]))}
                  placeholder={t('access.add')}
                  aria-label={t('access.search')}
                />
              </label>
            )}
            <ul className="people">
              {needle ? (
                matches.length ? (
                  matches.map((u) => (
                    <li key={pkey(u)}>
                      <PrincipalLabel p={u} />
                      <button className="add-btn" onClick={() => add(u)}><Icon name="plus" size={14} /> {t('access.addBtn')}</button>
                    </li>
                  ))
                ) : (
                  <li className="muted small">{t('access.noMatch', { q: q.trim() })}</li>
                )
              ) : (
                entries.map((e) => (
                  <li key={pkey(e)}>
                    <PrincipalLabel p={e} me={me} />
                    <select
                      value={e.level}
                      aria-label={t('access.levelFor', { name: e.name })}
                      disabled={!canEdit || locked(e)}
                      onChange={(ev) => setEntries(entries.map((x) => (pkey(x) === pkey(e) ? { ...x, level: ev.target.value as Entry['level'] } : x)))}
                    >
                      <option value="view">{t('access.view')}</option>
                      <option value="edit">{t('access.edit')}</option>
                    </select>
                    {/* Placeholder keeps rows aligned when the remove button is hidden. */}
                    {canEdit && !locked(e) ? (
                      <button className="ghost icon" aria-label={t('access.remove', { name: e.name })} onClick={() => setEntries(entries.filter((x) => pkey(x) !== pkey(e)))}>
                        <Icon name="x" size={14} />
                      </button>
                    ) : (
                      canEdit && <span style={{ width: 30 }} />
                    )}
                  </li>
                ))
              )}
            </ul>
          </>
        )}
      </div>

      {inherited.length > 0 && (
        <div className="inherit-note">
          <Icon name="lock" size={14} />
          <span>{t('access.inherited', { pages: inherited.map((p) => `“${p.title}”`).join(', ') })}</span>
        </div>
      )}
    </Modal>
  )
}
