import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiCalendarEventLine,
  RiFilmLine,
  RiTv2Line,
} from 'react-icons/ri'
import { api, ApiError, type CalendarItem } from '../api'
import { FocusProvider, useFocusable } from '../hooks/useFocus'
import { Sidebar } from '../components/Sidebar'
import { imageUrl } from '../util/imageUrl'

/*
 * Upcoming movie releases (Radarr) and episode air dates (Sonarr).
 *
 * river-web shows a month grid with hover tooltips; neither works from a
 * remote at 10 ft, so this is an agenda instead: a focusable list grouped by
 * day, with the focused entry's details in a panel on the right. The window
 * is two weeks, paged with Earlier / Later.
 */

const WINDOW_DAYS = 14

// Local YYYY-MM-DD key (not UTC) so events group onto the day the user sees.
// Mirrors river-web's CalendarPage.
function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function startOfToday(): Date {
  const n = new Date()
  return new Date(n.getFullYear(), n.getMonth(), n.getDate())
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days)
}

function episodeCode(it: CalendarItem): string {
  return `S${pad2(it.seasonNumber ?? 0)}E${pad2(it.episodeNumber ?? 0)}`
}

function subtitle(it: CalendarItem): string {
  if (it.type === 'episode') {
    return [episodeCode(it), it.episodeTitle].filter(Boolean).join(' · ')
  }
  return it.releaseType
    ? `${it.releaseType[0].toUpperCase()}${it.releaseType.slice(1)} release`
    : 'Movie'
}

// Download state — same rules as river-web's CalendarPage:
//   downloaded — file is present (grabbed + imported)
//   missing    — release/air date has passed but no file yet
//   upcoming   — not yet released/aired, so not ready to download
type EventState = 'downloaded' | 'missing' | 'upcoming'

function eventState(it: CalendarItem): EventState {
  if (it.hasFile) return 'downloaded'
  // A movie isn't downloadable until its digital release, even if it's already
  // in cinemas — base availability on that date when Radarr knows it.
  const availableDate = it.digitalRelease || it.date
  return new Date(availableDate).getTime() <= Date.now() ? 'missing' : 'upcoming'
}

const STATE_LABEL: Record<EventState, string> = {
  downloaded: 'Downloaded',
  missing: 'Missing',
  upcoming: 'Not yet available',
}

// Colours match river-web's calendar state borders.
const STATE_COLOR: Record<EventState, string> = {
  downloaded: '#4ade80',
  missing: '#f2544b',
  upcoming: '#4c9dff',
}

function dayLabel(d: Date): string {
  const today = startOfToday()
  const key = ymd(d)
  if (key === ymd(today)) return 'Today'
  if (key === ymd(addDays(today, 1))) return 'Tomorrow'
  if (key === ymd(addDays(today, -1))) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

function rangeLabel(start: Date, end: Date): string {
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }
  return `${start.toLocaleDateString(undefined, opts)} – ${end.toLocaleDateString(undefined, { ...opts, year: 'numeric' })}`
}

// Outcome of one fetch, tagged with the window + attempt it was for, so a
// stale window simply reads as "still loading" instead of being reset.
interface LoadResult {
  requestKey: string
  items: CalendarItem[]
  notConfigured: boolean
  error: string | null
}

interface DayGroup {
  key: string
  date: Date
  items: CalendarItem[]
}

// Group by local day. Radarr/Sonarr filter on UTC, so drop anything that
// lands just outside the window once converted to local time.
function groupByDay(items: CalendarItem[], startKey: string, endKey: string): DayGroup[] {
  const map = new Map<string, DayGroup>()
  for (const it of items) {
    const date = new Date(it.date)
    const key = ymd(date)
    if (key < startKey || key > endKey) continue
    const g = map.get(key)
    if (g) g.items.push(it)
    else map.set(key, { key, date, items: [it] })
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key))
}

export default function CalendarPage() {
  const navigate = useNavigate()
  const [windowStart, setWindowStart] = useState(startOfToday)
  const [result, setResult] = useState<LoadResult | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [selected, setSelected] = useState<CalendarItem | null>(null)
  // Focus the first entry when the page opens, but not after paging with
  // Earlier / Later — focus should stay on the button so it can be pressed
  // again.
  const [focusListOnLoad, setFocusListOnLoad] = useState(true)

  const windowEnd = addDays(windowStart, WINDOW_DAYS - 1)
  const startKey = ymd(windowStart)
  const endKey = ymd(windowEnd)
  const requestKey = `${startKey}/${endKey}/${reloadKey}`

  useEffect(() => {
    let alive = true
    api.getCalendar(startKey, endKey)
      .then(items => {
        if (alive) setResult({ requestKey, items, notConfigured: false, error: null })
      })
      .catch(err => {
        if (!alive) return
        const notConfigured = err instanceof ApiError && err.status === 503
        const error = notConfigured ? null : err instanceof Error ? err.message : 'Failed to load calendar'
        setResult({ requestKey, items: [], notConfigured, error })
      })
    return () => { alive = false }
  }, [startKey, endKey, requestKey])

  const current = result?.requestKey === requestKey ? result : null
  const loaded = current !== null
  const notConfigured = current?.notConfigured ?? false
  const error = current?.error ?? null
  const groups = groupByDay(current?.items ?? [], startKey, endKey)

  function page(days: number) {
    setFocusListOnLoad(false)
    setSelected(null)
    setWindowStart(d => addDays(d, days))
  }

  function goToday() {
    setFocusListOnLoad(false)
    setSelected(null)
    setWindowStart(startOfToday())
  }

  const todayKey = ymd(startOfToday())

  return (
    <FocusProvider onBack={() => navigate('/')}>
      <div style={styles.page}>
        <Sidebar />

        <main style={styles.main}>
          <div style={styles.header}>
            <h2 style={styles.title}>Calendar</h2>
            <span style={styles.range}>{rangeLabel(windowStart, windowEnd)}</span>
            <div style={styles.controls}>
              <ControlButton
                label="Earlier"
                icon={<RiArrowLeftSLine />}
                overrides={{ left: 'sidebar' }}
                onSelect={() => page(-WINDOW_DAYS)}
              />
              <ControlButton label="Today" onSelect={goToday} />
              <ControlButton
                label="Later"
                icon={<RiArrowRightSLine />}
                iconAfter
                onSelect={() => page(WINDOW_DAYS)}
              />
            </div>
          </div>

          {notConfigured ? (
            <Message>
              The calendar needs Radarr or Sonarr. Ask your server admin to set one up.
            </Message>
          ) : error ? (
            <div style={styles.error}>
              <span>{error}</span>
              <ControlButton label="Retry" onSelect={() => setReloadKey(k => k + 1)} />
            </div>
          ) : loaded && groups.length === 0 ? (
            <Message>Nothing scheduled for these two weeks.</Message>
          ) : (
            <div style={styles.body}>
              <div style={styles.list}>
                {groups.map((g, gi) => (
                  <section key={g.key} style={styles.section}>
                    <h3 style={{ ...styles.dayHeader, ...(g.key === todayKey ? styles.dayHeaderToday : {}) }}>
                      {dayLabel(g.date)}
                    </h3>
                    {g.items.map((it, i) => (
                      <AgendaRow
                        key={`${startKey}:${g.key}:${i}`}
                        item={it}
                        autoFocus={focusListOnLoad && gi === 0 && i === 0}
                        firstOfDay={i === 0}
                        onFocus={() => setSelected(it)}
                      />
                    ))}
                  </section>
                ))}
              </div>
              {/* Before anything in the list is focused (e.g. after paging),
                  preview the first entry rather than an empty panel. */}
              <DetailPanel item={selected ?? groups[0]?.items[0] ?? null} />
            </div>
          )}
        </main>
      </div>
    </FocusProvider>
  )
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div style={styles.message}>
      <RiCalendarEventLine style={styles.messageIcon} />
      <p style={{ margin: 0 }}>{children}</p>
    </div>
  )
}

function ControlButton({
  label, icon, iconAfter, overrides, onSelect,
}: {
  label: string
  icon?: React.ReactNode
  iconAfter?: boolean
  overrides?: { up?: string; down?: string; left?: string; right?: string }
  onSelect: () => void
}) {
  const ref = useFocusable<HTMLButtonElement>(onSelect, { overrides })
  return (
    <button ref={ref} tabIndex={-1} onClick={onSelect} style={styles.control}>
      {!iconAfter && icon}
      <span>{label}</span>
      {iconAfter && icon}
    </button>
  )
}

function AgendaRow({
  item, autoFocus, firstOfDay, onFocus,
}: {
  item: CalendarItem
  autoFocus: boolean
  // The first row of a day also brings the day header (its previous
  // sibling) into view, so scrolling up never hides which day you're on.
  firstOfDay: boolean
  onFocus: () => void
}) {
  const ref = useFocusable<HTMLDivElement>(undefined, {
    autoFocus,
    overrides: { left: 'sidebar' },
    onFocusChange: focused => {
      if (!focused) return
      if (firstOfDay) ref.current?.previousElementSibling?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      onFocus()
    },
  })
  const state = eventState(item)
  return (
    <div ref={ref} style={{ ...styles.row, borderRightColor: STATE_COLOR[state] }}>
      <Poster src={item.poster} style={styles.rowPoster} />
      <span style={styles.rowIcon}>{item.type === 'movie' ? <RiFilmLine /> : <RiTv2Line />}</span>
      <div style={styles.rowText}>
        <div style={styles.rowTitle}>{item.title}</div>
        <div style={styles.rowSubtitle}>{subtitle(item)}</div>
      </div>
      <span style={{ ...styles.statePill, color: STATE_COLOR[state] }}>{STATE_LABEL[state]}</span>
    </div>
  )
}

function DetailPanel({ item }: { item: CalendarItem | null }) {
  if (!item) return <aside style={styles.detail} />
  const state = eventState(item)
  const date = new Date(item.date)
  const when = date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  return (
    <aside style={styles.detail}>
      <Poster src={item.poster} style={styles.detailPoster} />
      <h3 style={styles.detailTitle}>{item.title}</h3>
      <div style={styles.detailSubtitle}>{subtitle(item)}</div>
      <div style={styles.detailMeta}>
        <span>{when}</span>
        <span style={{ color: STATE_COLOR[state] }}>{STATE_LABEL[state]}</span>
      </div>
      {item.overview && <p style={styles.detailOverview}>{item.overview}</p>}
    </aside>
  )
}

// Sonarr posters often come from a CDN the WebView can't reach; fall back to
// a blank tile rather than a broken-image icon.
function Poster({ src, style }: { src: string; style: React.CSSProperties }) {
  const url = imageUrl(src, 'poster')
  const [failed, setFailed] = useState<string | null>(null)
  if (!url || failed === url) return <div style={{ ...style, ...styles.posterFallback }} />
  return <img src={url} alt="" loading="lazy" style={style} onError={() => setFailed(url)} />
}

const styles: Record<string, React.CSSProperties> = {
  page: {
    height: '100vh',
    overflow: 'hidden',
    paddingLeft: 'var(--sidebar-rail)',
  },
  main: {
    height: '100%',
    boxSizing: 'border-box',
    padding: 'calc(var(--safe-y) + 1.5rem) var(--safe-x) var(--safe-y)',
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
  },
  header: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '1rem',
  },
  title: {
    margin: 0,
    fontSize: '1.75rem',
    fontWeight: 600,
  },
  range: {
    color: 'var(--text-muted)',
    fontSize: '1rem',
  },
  controls: {
    marginLeft: 'auto',
    display: 'flex',
    gap: '0.75rem',
  },
  control: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.35rem',
    padding: '0.6rem 1.2rem',
    fontSize: '1rem',
    color: 'var(--text)',
    background: 'var(--bg-elev-2)',
    border: 'none',
    borderRadius: '999px',
    cursor: 'pointer',
  },
  body: {
    flex: 1,
    minHeight: 0,
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 26rem',
    gap: '2rem',
  },
  list: {
    overflowY: 'auto',
    scrollbarWidth: 'none',
    // Room for the focus ring, which is drawn outside the row.
    padding: '0.5rem 0.75rem 2rem',
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.6rem',
  },
  dayHeader: {
    margin: 0,
    fontSize: '1.1rem',
    fontWeight: 600,
    color: 'var(--text-muted)',
  },
  dayHeaderToday: {
    color: 'var(--accent)',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '1rem',
    padding: '0.6rem 1.25rem 0.6rem 0.6rem',
    background: 'var(--bg-elev)',
    borderRadius: 'var(--radius-md)',
    borderRight: '0.35rem solid transparent',
    // Rows are wide; the global .focused scale would push them past the
    // list edges. The focus ring alone is enough.
    transform: 'none',
    // Keep the focus ring (drawn outside the row) clear of the list's
    // edges when the focus manager scrolls a row into view.
    scrollMarginBlock: '1rem',
  },
  rowPoster: {
    width: '3rem',
    height: '4.5rem',
    objectFit: 'cover',
    borderRadius: '0.4rem',
    flexShrink: 0,
  },
  rowIcon: {
    fontSize: '1.25rem',
    color: 'var(--text-muted)',
    display: 'grid',
    placeItems: 'center',
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    fontSize: '1.15rem',
    fontWeight: 600,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  rowSubtitle: {
    fontSize: '0.95rem',
    color: 'var(--text-muted)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  statePill: {
    fontSize: '0.9rem',
    fontWeight: 600,
    whiteSpace: 'nowrap',
  },
  detail: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    overflow: 'hidden',
  },
  detailPoster: {
    width: '14rem',
    height: '21rem',
    objectFit: 'cover',
    borderRadius: 'var(--radius-md)',
  },
  detailTitle: {
    margin: '0.5rem 0 0',
    fontSize: '1.5rem',
    fontWeight: 600,
  },
  detailSubtitle: {
    fontSize: '1.05rem',
    color: 'var(--text-muted)',
  },
  detailMeta: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
    fontSize: '1rem',
    fontWeight: 600,
  },
  detailOverview: {
    margin: 0,
    fontSize: '1rem',
    lineHeight: 1.5,
    color: 'var(--text-muted)',
    display: '-webkit-box',
    WebkitLineClamp: 8,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
  posterFallback: {
    background: 'var(--bg-elev-3)',
  },
  message: {
    display: 'flex',
    alignItems: 'center',
    gap: '1rem',
    color: 'var(--text-muted)',
    fontSize: '1.1rem',
    maxWidth: '44rem',
  },
  messageIcon: {
    fontSize: '2rem',
    flexShrink: 0,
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
}
