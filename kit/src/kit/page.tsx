import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { ArrowUp } from 'lucide-react'
import { goBack } from './bento'
import { cn, slug, toneColor, type Tone } from './lib'

/* ─── index registry ──────────────────────────────────────────────────────── */

type Entry = { key: string; id: string; label: ReactNode; level: 2 | 3 }
type Registry = { register: (e: Entry) => () => void }
const IndexCtx = createContext<Registry | null>(null)
/** The ids of the numbered main sections, in order; empty when the page is not numbered. Its own context, so a change in numbering never re-registers a section. */
const NumbersCtx = createContext<string[]>([])
/** Where a section's back link goes (`Page back`), when the page has sections to come back from. */
const BackCtx = createContext<{ to: string; label: ReactNode } | null>(null)

/**
 * The page shell: faint glow, a readable column and, on wide screens, a sticky side
 * index built from the `Section`s inside it. Put everything inside one `Page`.
 *
 * With two or more main sections the page is numbered: "01" before each entry of the index, and
 * the same number opening the section's eyebrow. `numbered={false}` turns that off.
 *
 * `lead` starts the page with a board (a `Bento`) across the full width, above the index and the
 * text. The board carries the title in its largest tile, so leave `Title` out; only `topline`
 * sits above it. What follows may be long, short or nothing. With one section or none there is
 * no index, no numbering and no back links, and the text starts at the board's left edge.
 *
 * Direct children flow in the text column (680px max). Diagrams, charts, `Wide` and
 * `Section` span the full content width. `MarginNote`s float into the right margin when
 * there is room, and sit inline otherwise.
 */
export function Page({
  children,
  index = true,
  indexTitle,
  indexFooter,
  numbered = true,
  lead,
  topline,
  divider,
  back,
  glow = true,
  width = 'text',
  className,
}: {
  children?: ReactNode
  /** Show the sticky side index (desktop only). Needs at least two indexed sections. */
  index?: boolean
  /** The line above the index. Default "On this page"; pass the document's short name instead. */
  indexTitle?: ReactNode
  /** Anything under the index: a count of open questions, a link, a date. */
  indexFooter?: ReactNode
  /** Number the main sections, in the index and in their eyebrows. Needs two or more. Default on. */
  numbered?: boolean
  /** Full-width content above the index and the text: a `Bento`. Nothing else goes above it but `topline`. */
  lead?: ReactNode
  /** One quiet line above `lead`: what this is, whose, when. */
  topline?: ReactNode
  /** A labelled rule between `lead` and the text, e.g. "Full read-out". Leave it out when little follows. */
  divider?: ReactNode
  /** Gives every main section a link back to this id (the board): `{ to: 'board', label: 'Summary' }`. */
  back?: { to: string; label: ReactNode }
  /** The faint warm/teal background glow. */
  glow?: boolean
  /**
   * How wide the content goes. text: a 980px column (the default). wide: up to 1320px. full: the
   * whole window, for big tables, calendars, boards and dashboards-like pages. Running text keeps
   * its readable measure in all of them; use `Wide` or your own grids for what should fill it.
   */
  width?: 'text' | 'wide' | 'full'
  className?: string
}) {
  const [entries, setEntries] = useState<Entry[]>([])
  const register = useCallback((e: Entry) => {
    setEntries((xs) => [...xs.filter((x) => x.key !== e.key), e])
    return () => setEntries((xs) => xs.filter((x) => x.key !== e.key))
  }, [])

  // document order, not registration order
  const ordered = useMemo(() => {
    const pos = (id: string) => document.getElementById(id)
    return [...entries].sort((a, b) => {
      const A = pos(a.id)
      const B = pos(b.id)
      if (!A || !B) return 0
      return A.compareDocumentPosition(B) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    })
  }, [entries])

  const active = useActive(ordered.map((e) => e.id))
  const showIndex = index && ordered.length > 1
  const mains = useMemo(() => ordered.filter((e) => e.level === 2).map((e) => e.id), [ordered])
  const numbers = numbered && showIndex && mains.length > 1
  const registry = useMemo(() => ({ register }), [register])
  const mainsKey = numbers ? mains.join('\n') : ''
  const numberedIds = useMemo(() => (mainsKey ? mainsKey.split('\n') : []), [mainsKey])
  const backTo = back?.to
  const backLabel = back?.label
  const backLink = useMemo(() => (backTo && mains.length > 1 ? { to: backTo, label: backLabel } : null), [backTo, backLabel, mains.length])

  return (
    <IndexCtx.Provider value={registry}>
      <NumbersCtx.Provider value={numberedIds}>
      <BackCtx.Provider value={backLink}>
      <div className={cn('relative isolate min-h-full', className)}>
        {glow && <div className="kit-glow" aria-hidden />}
        <div
          className={cn(
            'relative z-[1] mx-auto px-5 pb-24 sm:px-8 lg:px-12 xl:px-14',
            lead ? 'pt-5 md:pt-7' : 'pt-10 md:pt-16',
            width === 'full' ? 'max-w-none' : 'max-w-[1320px]',
          )}
        >
          {lead && topline && <div className="mb-4 text-[13px] leading-[18px] text-quiet md:mb-5">{topline}</div>}
          {lead}
          {lead && divider && (
            <div className="my-12 flex items-center gap-4 md:my-16">
              <div className="h-px flex-1 bg-line" />
              <span className="eyebrow text-faint">{divider}</span>
              <div className="h-px flex-1 bg-line" />
            </div>
          )}
          {children != null && children !== false && (
          <div
            className={cn(
              lead && !divider && 'mt-10 md:mt-14',
              showIndex && 'lg:grid lg:grid-cols-[188px_minmax(0,1fr)] lg:gap-x-14 xl:grid-cols-[200px_minmax(0,1fr)] xl:gap-x-16',
            )}
          >
          {showIndex && (
            <nav aria-label="On this page" className="hidden lg:block">
              {/* Scrolls on its own when it is taller than the window. The side padding keeps the
                  footer's hairline ring from being clipped by the scroll box. */}
              <div className="sticky top-8 -mx-1 flex max-h-[calc(100dvh-4rem)] flex-col gap-6 overflow-y-auto px-1 pb-4">
                <div className={cn('pr-2 text-[13px] leading-[1.45]', indexTitle ? 'text-quiet' : 'font-medium text-strong')}>{indexTitle ?? 'On this page'}</div>
                <ol className="flex flex-col">
                  {ordered.map((e) => {
                    const on = e.id === active
                    const n = numbers && e.level === 2 ? mains.indexOf(e.id) + 1 : 0
                    return (
                      <li key={e.key}>
                        <a
                          href={`#${e.id}`}
                          aria-current={on ? 'location' : undefined}
                          className={cn(
                            'relative border-l py-[7px] leading-[1.35] transition-colors duration-300',
                            // the number has its own gutter: 2 digits of 11px mono, then 10px
                            n ? 'flex items-baseline gap-2.5' : 'block',
                            e.level === 2 ? 'pl-4 text-[13.5px]' : numbers ? 'pl-[39.5px] text-[12.5px]' : 'pl-7 text-[12.5px]',
                            on
                              ? 'border-orange text-value'
                              : 'border-line text-quiet hover:border-line-strong hover:text-strong',
                            on && numbers && 'font-medium',
                          )}
                        >
                          {n > 0 && (
                            <span aria-hidden className="tnum shrink-0 font-mono text-[11px] font-normal text-faint">
                              {String(n).padStart(2, '0')}
                            </span>
                          )}
                          {e.label}
                        </a>
                      </li>
                    )
                  })}
                </ol>
                {indexFooter && <div className="text-[12.5px] leading-[1.45] text-quiet">{indexFooter}</div>}
              </div>
            </nav>
          )}
          <main
            className={cn(
              'kit-flow min-w-0',
              // under a board the text starts at the board's left edge, also without an index
              width !== 'text' ? 'max-w-none' : showIndex || lead ? 'max-w-[980px]' : 'mx-auto max-w-[980px]',
            )}
          >
            <div className="kit-flow-inner">{children}</div>
          </main>
          </div>
          )}
        </div>
      </div>
      </BackCtx.Provider>
      </NumbersCtx.Provider>
    </IndexCtx.Provider>
  )
}

function useActive(ids: string[]) {
  const [active, setActive] = useState<string | undefined>(ids[0])
  const key = ids.join('|')
  useEffect(() => {
    if (!ids.length) return
    let raf = 0
    const run = () => {
      raf = 0
      const line = Math.min(window.innerHeight * 0.3, 240)
      let cur = ids[0]
      for (const id of ids) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top <= line) cur = id
      }
      // at the very bottom, the last section is the one being read
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1]
      setActive(cur)
    }
    const on = () => (raf ||= requestAnimationFrame(run))
    run()
    window.addEventListener('scroll', on, { passive: true })
    window.addEventListener('resize', on)
    return () => {
      window.removeEventListener('scroll', on)
      window.removeEventListener('resize', on)
      cancelAnimationFrame(raf)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return active
}

/* ─── Section ─────────────────────────────────────────────────────────────── */

/**
 * A titled part of the page. Registers itself in the side index.
 * Children flow like the page: text column, wide blocks, margin notes.
 */
export function Section({
  id,
  eyebrow,
  title,
  lede,
  index,
  level = 2,
  children,
  className,
}: {
  /** Anchor id. Defaults to a slug of `index` or `title` when they are strings. */
  id?: string
  /**
   * The short line above the title. On a numbered page it opens with the section's number
   * ("02 · What happened"); without an eyebrow, the index label is used there when it differs
   * from the title.
   */
  eyebrow?: ReactNode
  title?: ReactNode
  lede?: ReactNode
  /** Label in the side index. Defaults to `title` if it is a string; `false` hides it. */
  index?: ReactNode | false
  /** 2 = main section (big Light title), 3 = subsection (smaller title, indented in the index). */
  level?: 2 | 3
  children?: ReactNode
  className?: string
}) {
  const reg = useContext(IndexCtx)
  const key = useId()
  const label = index === false ? null : (index ?? (typeof title === 'string' ? title : null))
  const anchor =
    id ?? (typeof label === 'string' ? slug(label) : typeof title === 'string' ? slug(title) : `s${key.replace(/:/g, '')}`)

  useLayoutEffect(() => {
    if (!reg || label == null) return
    return reg.register({ key, id: anchor, label, level })
  }, [reg, key, anchor, label, level])

  const H = level === 2 ? 'h2' : 'h3'
  const n = useContext(NumbersCtx).indexOf(anchor) + 1
  const backLink = useContext(BackCtx)
  const back = level === 2 && label != null ? backLink : null
  const tag = eyebrow ?? (n > 0 && label !== title ? label : null)
  return (
    <section
      id={anchor}
      data-wide
      className={cn(
        'kit-flow scroll-mt-8',
        level === 2 ? 'mt-24 first:mt-0 md:mt-32' : 'mt-16 md:mt-20',
        className,
      )}
    >
      <div className="kit-flow-inner">
        {(n > 0 || eyebrow || back || title || lede) && (
          <header className={level === 2 ? 'mb-8 md:mb-10' : 'mb-6'}>
            {(n > 0 || eyebrow || back) && (
              <div className="mb-4 flex items-center justify-between gap-4">
                <Eyebrow className="flex items-baseline gap-2">
                  {n > 0 && <span className="tnum">{String(n).padStart(2, '0')}</span>}
                  {n > 0 && tag && <span aria-hidden>·</span>}
                  {tag && <span>{tag}</span>}
                </Eyebrow>
                {back && (
                  <button
                    type="button"
                    onClick={() => goBack(back.to)}
                    className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md text-[13px] text-faint transition-colors hover:text-strong"
                  >
                    {back.label} <ArrowUp size={13} strokeWidth={1.9} aria-hidden />
                  </button>
                )}
              </div>
            )}
            {title && (
              <H
                className={cn(
                  'font-normal text-balance text-value',
                  level === 2
                    ? 'text-[25px] leading-[1.15] tracking-[-0.02em] md:text-[30px] md:leading-[1.12]'
                    : 'text-[19px] leading-[1.25] tracking-[-0.012em] md:text-[21px]',
                )}
              >
                {title}
              </H>
            )}
            {lede && (
              <p
                className={cn(
                  'text-pretty text-body',
                  level === 2 ? 'mt-4 text-[17px] leading-[1.6]' : 'mt-2.5 text-[16px] leading-[1.6] text-quiet',
                )}
              >
                {lede}
              </p>
            )}
          </header>
        )}
        {children}
      </div>
    </section>
  )
}

/* ─── typography ──────────────────────────────────────────────────────────── */

/** Uppercase tracked label. Tone colours it (default quiet ink). */
export function Eyebrow({
  children,
  tone = 'neutral',
  className,
  as: As = 'div',
}: {
  children: ReactNode
  tone?: Tone
  className?: string
  as?: 'div' | 'span' | 'p'
}) {
  return (
    <As className={cn('eyebrow', className)} style={tone !== 'neutral' ? { color: toneColor(tone) } : undefined}>
      {children}
    </As>
  )
}

/**
 * The page title (h1). `eyebrow` is one quiet sentence-case line above it: what this is, whose,
 * when. Follow it with a `Lede`, and `Facts` when a few numbers frame the page.
 */
export function Title({
  children,
  eyebrow,
  size = 'lg',
  className,
}: {
  children: ReactNode
  eyebrow?: ReactNode
  /** lg: page title. md: for pages that lead with something else. */
  size?: 'lg' | 'md'
  className?: string
}) {
  return (
    <header data-wide className={cn(size === 'lg' ? 'mb-6' : 'mb-8 md:mb-10', className)}>
      {eyebrow && <div className="mb-5 text-[13px] leading-[18px] font-medium text-quiet">{eyebrow}</div>}
      <h1
        className={cn(
          'font-normal text-balance text-value',
          size === 'lg'
            ? 'max-w-[14em] text-[36px] leading-[1.02] tracking-[-0.036em] sm:text-[46px] md:text-[58px]'
            : 'max-w-[18em] text-[28px] leading-[1.12] tracking-[-0.024em] md:text-[36px]',
        )}
      >
        {children}
      </h1>
    </header>
  )
}

/** Intro paragraph under the title: larger, calm. `<strong>` lifts key phrases to full value. */
export function Lede({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        'text-[18px] leading-[1.6] text-pretty text-[rgb(var(--ink)/0.8)] md:text-[19px] md:leading-[1.58] [&_strong]:font-medium [&_strong]:text-value',
        className,
      )}
    >
      {children}
    </p>
  )
}

/**
 * A strip of a few facts under the lede: who, how long, how many, when. Values in the title's
 * ink, labels quiet, a hairline above. Three to five; a number that needs explaining is a `Stat`.
 */
export function Facts({ items, className }: { items: Array<{ value: ReactNode; label: ReactNode }>; className?: string }) {
  return (
    <dl className={cn('tnum flex flex-wrap gap-x-10 gap-y-3 border-t border-line pt-5 text-[13px] leading-[1.35] text-quiet', className)}>
      {items.map((f, i) => (
        <div key={i} className="flex flex-col-reverse">
          <dt>{f.label}</dt>
          <dd className="text-[17px] text-value">{f.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Document typography for plain HTML: p, ul, ol, table, code, pre, blockquote, h3, h4, hr. */
export function Prose({ children, className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('kit-prose', className)} {...rest}>
      {children}
    </div>
  )
}

/** Lets any block span the full content width (and the margin) instead of the text column. */
export function Wide({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-wide className={cn('min-w-0', className)}>
      {children}
    </div>
  )
}
