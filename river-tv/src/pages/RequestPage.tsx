import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { RiAddCircleLine, RiCheckLine, RiErrorWarningLine, RiFilmLine, RiTv2Line } from 'react-icons/ri'
import { api, ApiError } from '../api'
import { FocusProvider, useFocusable } from '../hooks/useFocus'
import { useRequestAvailability } from '../hooks/useRequestAvailability'
import { Sidebar } from '../components/Sidebar'
import { PosterCard } from '../components/PosterCard'
import { Popup } from '../components/Popup'
import { imageUrl } from '../util/imageUrl'
import { requestItems, type RequestItem, type RequestTab } from '../util/requestItems'

/*
 * Search Radarr (movies) / Sonarr (shows) and ask the server to grab a title.
 *
 * Mirrors river-web's / river-mobile's RequestPage, adapted for the remote:
 * results are a focusable poster grid, and OK opens a confirm popup rather
 * than requesting straight away — one stray OK in a grid shouldn't start a
 * download. Accepts ?q= so SearchPage can hand off a query that found
 * nothing in the library.
 */

// Wait this long after the last keystroke before firing the query.
const DEBOUNCE_MS = 300
// Lookups can return dozens of hits; keep the focusable count sane on Fire TV.
const MAX_RESULTS = 40
const COLS = 8

type ReqState = 'requesting' | 'done' | 'error'

const TABS: { key: RequestTab; label: string; icon: React.ReactNode }[] = [
  { key: 'movies', label: 'Movies', icon: <RiFilmLine /> },
  { key: 'shows', label: 'TV Shows', icon: <RiTv2Line /> },
]

// Movies key on tmdbId, shows on tvdbId — the two id spaces can collide.
function itemKey(item: RequestItem): string {
  return `${item.kind}:${item.id}`
}

// Outcome of one search, tagged with the query it was for so a stale
// response reads as "still searching" instead of flashing old results.
interface SearchOutcome {
  searchKey: string
  items: RequestItem[]
  notConfigured: boolean
  error: string | null
}

export default function RequestPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const initialQuery = params.get('q') ?? ''
  const availability = useRequestAvailability()
  const [tab, setTab] = useState<RequestTab>('movies')
  const [q, setQ] = useState(initialQuery)
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  // Request state for this visit, kept across searches so a title requested
  // earlier still reads as requested if it shows up again.
  const [reqState, setReqState] = useState<Map<string, ReqState>>(new Map())
  const inFlight = useRef(new Set<string>())
  const [selected, setSelected] = useState<RequestItem | null>(null)
  // Arriving from Search with a query: focus the first result rather than
  // the input. Dropped as soon as the user edits the query or switches tab.
  const [focusResults, setFocusResults] = useState(initialQuery !== '')

  // Only offer the tabs whose integration is configured. Until availability
  // is known, show both rather than flicker.
  const tabs = TABS.filter(t => !availability || (t.key === 'movies' ? availability.radarr : availability.sonarr))
  const activeTab = tabs.some(t => t.key === tab) ? tab : (tabs[0]?.key ?? tab)

  const query = q.trim()
  const searchKey = `${activeTab}/${query}/${reloadKey}`

  useEffect(() => {
    if (!query) return
    let alive = true
    const t = window.setTimeout(() => {
      const search = activeTab === 'movies'
        ? api.searchMovieRequests(query).then(r => requestItems('movies', r, []))
        : api.searchShowRequests(query).then(r => requestItems('shows', [], r))
      search
        .then(items => {
          if (alive) setOutcome({ searchKey, items: items.slice(0, MAX_RESULTS), notConfigured: false, error: null })
        })
        .catch(err => {
          if (!alive) return
          // 503 = the Radarr/Sonarr integration isn't configured on the server.
          const notConfigured = err instanceof ApiError && err.status === 503
          const error = notConfigured ? null : err instanceof Error ? err.message : 'Search failed'
          setOutcome({ searchKey, items: [], notConfigured, error })
        })
    }, DEBOUNCE_MS)
    return () => { alive = false; window.clearTimeout(t) }
  }, [query, activeTab, searchKey])

  const current = query && outcome?.searchKey === searchKey ? outcome : null
  const searching = query !== '' && current === null
  const items = current?.items ?? []
  const integration = activeTab === 'movies' ? 'Radarr' : 'Sonarr'

  function stateOf(item: RequestItem): ReqState | 'added' | null {
    return item.added ? 'added' : reqState.get(itemKey(item)) ?? null
  }

  async function request(item: RequestItem) {
    const key = itemKey(item)
    const state = stateOf(item)
    // inFlight guards a double OK press landing before the re-render.
    if (state === 'added' || state === 'done' || inFlight.current.has(key)) return
    inFlight.current.add(key)
    setReqState(prev => new Map(prev).set(key, 'requesting'))
    try {
      if (item.kind === 'movies') await api.requestMovie(item.id, item.title, item.year)
      else await api.requestShow(item.id, item.title, item.year)
      setReqState(prev => new Map(prev).set(key, 'done'))
    } catch {
      setReqState(prev => new Map(prev).set(key, 'error'))
    } finally {
      inFlight.current.delete(key)
    }
  }

  return (
    <FocusProvider onBack={() => navigate('/')}>
      <div style={styles.page}>
        <Sidebar />

        <main style={styles.main}>
          <div style={styles.header}>
            <h1 style={styles.title}>Request</h1>
            {tabs.length > 1 && (
              <div style={styles.tabs}>
                {tabs.map((t, i) => (
                  <TabButton
                    key={t.key}
                    label={t.label}
                    icon={t.icon}
                    active={t.key === activeTab}
                    overrides={i === 0 ? { left: 'sidebar' } : undefined}
                    onSelect={() => { setFocusResults(false); setTab(t.key) }}
                  />
                ))}
              </div>
            )}
            <SearchInput
              value={q}
              autoFocus={initialQuery === ''}
              placeholder={activeTab === 'movies' ? 'Search for a movie to request…' : 'Search for a TV show to request…'}
              onChange={next => { setFocusResults(false); setQ(next) }}
            />
          </div>

          {!query ? (
            <Message>Search for a {activeTab === 'movies' ? 'movie' : 'TV show'} to request it.</Message>
          ) : searching ? (
            <Message>Searching {integration}…</Message>
          ) : current?.notConfigured ? (
            <Message>Requests need {integration}. Ask your server admin to set it up.</Message>
          ) : current?.error ? (
            <div style={styles.error}>
              <span>{current.error}</span>
              <TabButton label="Retry" active={false} onSelect={() => setReloadKey(k => k + 1)} />
            </div>
          ) : items.length === 0 ? (
            <Message>No results for "{query}".</Message>
          ) : (
            <div style={styles.grid}>
              {items.map((item, i) => (
                <PosterCard
                  key={itemKey(item)}
                  title={item.title}
                  subtitle={item.year ? String(item.year) : undefined}
                  imageSrc={item.poster || undefined}
                  badge={<StateBadge state={stateOf(item)} />}
                  fill
                  autoFocus={focusResults && i === 0}
                  overrides={{ left: (i % COLS) === 0 ? 'sidebar' : undefined }}
                  onSelect={() => setSelected(item)}
                />
              ))}
            </div>
          )}
        </main>
      </div>

      {selected && (
        <RequestPopup
          item={selected}
          state={stateOf(selected)}
          onRequest={() => void request(selected)}
          onClose={() => setSelected(null)}
        />
      )}
    </FocusProvider>
  )
}

function RequestPopup({
  item, state, onRequest, onClose,
}: {
  item: RequestItem
  state: ReqState | 'added' | null
  onRequest: () => void
  onClose: () => void
}) {
  const requestable = state === null || state === 'error'
  // Pick the initially focused button once, on open. Deriving it from the
  // live state would hand focus to Close the moment a request starts, so a
  // double OK press would request and then close the popup.
  const [focusRequest] = useState(requestable)
  const label =
    state === 'added' || state === 'done' ? 'Requested' :
    state === 'requesting' ? 'Requesting…' :
    state === 'error' ? 'Try again' :
    'Request'
  return (
    <Popup onClose={onClose}>
      <div style={styles.popup}>
        <Poster src={item.poster} style={styles.popupPoster} />
        <div style={styles.popupBody}>
          <h2 style={styles.popupTitle}>{item.title}</h2>
          <div style={styles.popupMeta}>
            {item.kind === 'movies' ? <RiFilmLine /> : <RiTv2Line />}
            <span>{[item.kind === 'movies' ? 'Movie' : 'TV show', item.year || null].filter(Boolean).join(' · ')}</span>
          </div>
          {item.overview && <p style={styles.popupOverview}>{item.overview}</p>}
          {state === 'error' && <div style={styles.popupError}>Request failed. Try again.</div>}
          {(state === 'added' || state === 'done') && (
            <div style={styles.popupDone}>
              {state === 'done' ? 'Requested. It will appear in your library once downloaded.' : 'Already requested.'}
            </div>
          )}
          <div style={styles.popupActions}>
            <PopupButton
              label={label}
              icon={requestable ? <RiAddCircleLine /> : state === 'requesting' ? null : <RiCheckLine />}
              primary
              disabled={!requestable}
              autoFocus={focusRequest}
              onSelect={onRequest}
            />
            <PopupButton label="Close" autoFocus={!focusRequest} onSelect={onClose} />
          </div>
        </div>
      </div>
    </Popup>
  )
}

function StateBadge({ state }: { state: ReqState | 'added' | null }) {
  if (state === null) return null
  if (state === 'requesting') return <span style={styles.badge}>Requesting…</span>
  if (state === 'error') {
    return <span style={{ ...styles.badge, color: 'var(--error)' }}><RiErrorWarningLine /> Failed</span>
  }
  return <span style={{ ...styles.badge, color: '#4ade80' }}><RiCheckLine /> Requested</span>
}

function Message({ children }: { children: React.ReactNode }) {
  return <p style={styles.message}>{children}</p>
}

function TabButton({
  label, icon, active, overrides, onSelect,
}: {
  label: string
  icon?: React.ReactNode
  active: boolean
  overrides?: { left?: string }
  onSelect: () => void
}) {
  const ref = useFocusable<HTMLButtonElement>(onSelect, { overrides })
  return (
    <button
      ref={ref}
      tabIndex={-1}
      onClick={onSelect}
      style={{ ...styles.pill, ...(active ? styles.pillActive : {}) }}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
}

function PopupButton({
  label, icon, primary, disabled, autoFocus, onSelect,
}: {
  label: string
  icon?: React.ReactNode
  primary?: boolean
  disabled?: boolean
  autoFocus?: boolean
  onSelect: () => void
}) {
  // Disabled buttons stay focusable so focus doesn't jump around as the
  // request state changes underneath it; OK is just a no-op.
  const ref = useFocusable<HTMLButtonElement>(disabled ? undefined : onSelect, { autoFocus })
  return (
    <button
      ref={ref}
      tabIndex={-1}
      onClick={disabled ? undefined : onSelect}
      style={{
        ...styles.pill,
        ...(primary ? styles.pillActive : {}),
        ...(disabled ? styles.pillDisabled : {}),
      }}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
}

function SearchInput({
  value, autoFocus, placeholder, onChange,
}: {
  value: string
  autoFocus: boolean
  placeholder: string
  onChange: (next: string) => void
}) {
  // Same pattern as SearchPage: the wrapper takes spatial focus, and DOM
  // focus (and so the system keyboard) only fires on OK. Escape / Back
  // blurs the input so arrow-key nav takes over again.
  const inputRef = useRef<HTMLInputElement>(null)
  const wrapRef = useFocusable<HTMLDivElement>(
    () => inputRef.current?.focus(),
    { autoFocus, overrides: { left: 'sidebar' } },
  )

  return (
    <div ref={wrapRef} tabIndex={-1} style={styles.searchWrap}>
      <span style={styles.searchIcon}>⌕</span>
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape' || e.key === 'GoBack') {
            e.stopPropagation()
            inputRef.current?.blur()
          }
        }}
        placeholder={placeholder}
        style={styles.searchInput}
        autoComplete="off"
        autoCorrect="off"
      />
    </div>
  )
}

// Sonarr posters may come from a CDN the WebView can't reach; fall back to
// a blank tile rather than a broken-image icon.
function Poster({ src, style }: { src: string; style: React.CSSProperties }) {
  const url = imageUrl(src, 'poster')
  const [failed, setFailed] = useState<string | null>(null)
  if (!url || failed === url) return <div style={{ ...style, ...styles.posterFallback }} />
  return <img src={url} alt="" style={style} onError={() => setFailed(url)} />
}

const styles: Record<string, React.CSSProperties> = {
  page: {
    height: '100vh',
    overflowY: 'auto',
    paddingLeft: 'var(--sidebar-rail)',
    scrollbarWidth: 'none',
  },
  main: {
    padding: 'calc(var(--safe-y) + 1.5rem) var(--safe-x) calc(var(--safe-y) + 1.5rem)',
    display: 'flex',
    flexDirection: 'column',
    gap: '2rem',
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  },
  title: {
    margin: 0,
    fontSize: '2rem',
    fontWeight: 700,
    letterSpacing: '-0.02em',
  },
  tabs: {
    display: 'flex',
    gap: '0.75rem',
  },
  pill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.5rem',
    padding: '0.6rem 1.2rem',
    fontSize: '1rem',
    color: 'var(--text)',
    background: 'var(--bg-elev-2)',
    border: 'none',
    borderRadius: '999px',
    cursor: 'pointer',
  },
  pillActive: {
    background: 'var(--accent-soft)',
    color: 'var(--accent)',
    fontWeight: 600,
  },
  pillDisabled: {
    opacity: 0.6,
    cursor: 'default',
  },
  searchWrap: {
    display: 'flex',
    alignItems: 'center',
    gap: '1rem',
    background: 'var(--bg-elev)',
    borderRadius: 'var(--radius-md)',
    padding: '0 1.25rem',
    maxWidth: '50rem',
    scrollMargin: '2rem',
  },
  searchIcon: {
    fontSize: '1.5rem',
    color: 'var(--text-muted)',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: '3.5rem',
    background: 'transparent',
    border: 'none',
    outline: 'none',
    color: 'var(--text)',
    fontSize: '1.15rem',
    fontFamily: 'inherit',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))`,
    gap: '1.5rem 1.25rem',
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.25rem',
    padding: '0.25rem 0.6rem',
    fontSize: '0.8rem',
    fontWeight: 600,
    color: 'var(--text)',
    background: 'rgba(0, 0, 0, 0.75)',
    borderRadius: '999px',
  },
  message: {
    margin: 0,
    color: 'var(--text-muted)',
    fontSize: '1.1rem',
  },
  error: {
    display: 'flex',
    alignItems: 'center',
    gap: '1.25rem',
    padding: '1rem 1.25rem',
    background: 'rgba(255, 180, 171, 0.12)',
    color: 'var(--error)',
    borderRadius: 'var(--radius-md)',
    alignSelf: 'flex-start',
  },
  popup: {
    display: 'flex',
    gap: '1.75rem',
    width: '52rem',
    maxWidth: '100%',
  },
  popupPoster: {
    width: '14rem',
    height: '21rem',
    objectFit: 'cover',
    borderRadius: 'var(--radius-md)',
    flexShrink: 0,
  },
  popupBody: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  popupTitle: {
    margin: 0,
    fontSize: '1.6rem',
    fontWeight: 600,
  },
  popupMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    color: 'var(--text-muted)',
    fontSize: '1.05rem',
  },
  popupOverview: {
    margin: 0,
    fontSize: '1rem',
    lineHeight: 1.5,
    color: 'var(--text-muted)',
    display: '-webkit-box',
    WebkitLineClamp: 7,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
  popupError: {
    color: 'var(--error)',
    fontWeight: 600,
  },
  popupDone: {
    color: '#4ade80',
    fontWeight: 600,
  },
  popupActions: {
    marginTop: 'auto',
    display: 'flex',
    gap: '0.75rem',
    paddingTop: '0.5rem',
  },
  posterFallback: {
    background: 'var(--bg-elev-3)',
  },
}
