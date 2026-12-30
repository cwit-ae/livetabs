import { create } from "zustand"

import { groupIdOf, nextGroupId, normalizeTabs } from "./groups"
import type { TabGroup } from "./groups"

/**
 * One tab of an *isolated* workspace. Unlike `WorkspaceTab` it has an identity
 * of its own (`id`), so its address can change without it becoming another
 * tab, and one page can be open twice.
 */
export type SessionTab = {
  id: string
  /** What the tab shows ("form 42"). Opening a key that is open shows its tab. */
  key: string
  /** Where the tab is now: path, query and hash. */
  href: string
  title: string
  iconKey?: string
  /** The home tab: always there, always first, never closes. */
  home?: boolean
  pinned?: boolean
  groupId?: string | null
  /** The page is mounted. A tab that is not keeps its place and loads on its next visit. */
  live: boolean
  /** Holds work that closing would lose. Never closed or put to sleep on its own. */
  unsaved?: boolean
  /** The page keeps running (hidden) while another tab is on screen, instead of sleeping. */
  runs?: boolean
  /** A blank tab: the next page opened from it takes its place. */
  blank?: boolean
  /** Higher = used more recently. */
  lastUsed: number
}

export type SessionTabInput = Pick<SessionTab, "key" | "href" | "title"> &
  Partial<Pick<SessionTab, "iconKey" | "blank" | "groupId" | "runs">>

export type ClosedTab = SessionTabInput & { index: number }

export type TabSessionSnapshot = {
  version: number
  tabs: Array<
    Pick<SessionTab, "id" | "key" | "href" | "title"> &
      Partial<Pick<SessionTab, "iconKey" | "home" | "pinned" | "groupId" | "runs">>
  >
  groups: TabGroup[]
  activeId: string
}

export type TabSessionLimits = {
  /**
   * Most open tabs. Past it the least recently used tab closes; never one that
   * is pinned, unsaved or on screen, so the strip may exceed the limit when
   * nothing else is left. Default 20.
   */
  maxTabs: number
  /** Hidden tabs whose page stays mounted, on top of unsaved ones. Default 5. */
  keepLive: number
}

export type TabSessionOptions = Partial<TabSessionLimits> & {
  home: SessionTabInput
  /** How many closed tabs can be reopened. Default 20. */
  maxClosed?: number
}

export type TabSessionState = {
  tabs: SessionTab[]
  groups: TabGroup[]
  activeId: string
  /** Most recently closed first. */
  closed: ClosedTab[]
  limits: TabSessionLimits

  /** Adds a tab (always a new one) and returns its id. */
  add: (
    tab: SessionTabInput,
    options?: { activate?: boolean; afterId?: string; index?: number },
  ) => string
  /** Shows a tab. A folded group opens if the tab is inside it. */
  activate: (id: string) => void
  /** Changes what a tab is or says. */
  update: (
    id: string,
    patch: Partial<
      Pick<SessionTab, "key" | "href" | "title" | "iconKey" | "blank" | "unsaved" | "runs">
    >,
  ) => void
  /**
   * Removes tabs without asking anyone (ask first: see the workspace's
   * `close`). The home tab stays. Closing the tab on screen shows the one used
   * before it.
   */
  remove: (ids: string[], options?: { remember?: boolean }) => void
  /** Takes the last closed tab off the list (or the one at `index`). */
  takeClosed: (index?: number) => ClosedTab | null
  /** Pinned tabs sit together after the home tab and leave their group. */
  setPinned: (id: string, pinned: boolean) => void
  /** `arrayMove` semantics on the full list; see `moveTab` of the tabs store. */
  move: (id: string, toIndex: number, options?: { groupId?: string | null }) => void
  setLimits: (limits: Partial<TabSessionLimits>) => void

  createGroup: (input?: {
    title?: string
    color?: string
    ids?: string[]
  }) => string
  updateGroup: (
    groupId: string,
    patch: Partial<Pick<TabGroup, "title" | "color" | "collapsed">>,
  ) => void
  /** Dissolves a group; its tabs stay. */
  removeGroup: (groupId: string) => void
  /** Puts a tab in a group, or takes it out with `null`. */
  setGroup: (id: string, groupId: string | null) => void

  hydrate: (snapshot: TabSessionSnapshot) => void
  /** Back to the home tab alone. Nothing is remembered. */
  reset: () => void
}

let idCounter = 0

function nextTabId(): string {
  idCounter += 1
  return `lt_${idCounter.toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

const withoutEmptyGroups = (
  groups: TabGroup[],
  tabs: SessionTab[],
): TabGroup[] => {
  const used = new Set(tabs.map(groupIdOf))
  const next = groups.filter((g) => used.has(g.id))
  return next.length === groups.length ? groups : next
}

/** Home first, then pinned, then the rest; each part keeps its order. */
function arrange(tabs: SessionTab[]): SessionTab[] {
  const rank = (t: SessionTab) => (t.home ? 0 : t.pinned ? 1 : 2)
  return normalizeTabs(
    [...tabs].sort((a, b) => rank(a) - rank(b)),
  )
}

/** Tabs whose page is mounted: on screen, unsaved, and the last few used. */
function settleLive(
  tabs: SessionTab[],
  activeId: string,
  keepLive: number,
): SessionTab[] {
  const recent = new Set(
    tabs
      .filter((t) => t.live && !t.unsaved && t.id !== activeId)
      .sort((a, b) => b.lastUsed - a.lastUsed)
      .slice(0, Math.max(0, keepLive))
      .map((t) => t.id),
  )
  let changed = false
  const next = tabs.map((t) => {
    const live =
      t.id === activeId || (t.live && (t.unsaved === true || recent.has(t.id)))
    if (live === t.live) return t
    changed = true
    return { ...t, live }
  })
  return changed ? next : tabs
}

/** A tab store where a tab is a place of its own, not a path. */
export function createTabSessionStore(options: TabSessionOptions) {
  const maxClosed = options.maxClosed ?? 20
  let clock = 1

  const homeTab = (): SessionTab => ({
    groupId: null,
    ...options.home,
    title: options.home.title || "Home",
    id: "home",
    home: true,
    pinned: true,
    live: true,
    lastUsed: clock++,
  })

  const remember = (
    closed: ClosedTab[],
    tabs: SessionTab[],
    gone: Set<string>,
  ): ClosedTab[] => {
    const added = tabs.flatMap((t, index) =>
      gone.has(t.id) && !t.blank
        ? [
            {
              key: t.key,
              href: t.href,
              title: t.title,
              iconKey: t.iconKey,
              runs: t.runs,
              groupId: t.groupId ?? null,
              index,
            },
          ]
        : [],
    )
    return [...added.reverse(), ...closed].slice(0, maxClosed)
  }

  const first = homeTab()

  return create<TabSessionState>((set, get) => {
    type Core = Pick<TabSessionState, "tabs" | "groups" | "activeId" | "closed">

    /** Applies the two limits to a new list of tabs. */
    const settle = (next: Core): Core => {
      const { maxTabs, keepLive } = get().limits
      let { tabs, closed } = next
      const excess = tabs.length - Math.max(1, maxTabs)
      if (excess > 0) {
        const gone = new Set(
          tabs
            .filter((t) => !t.pinned && !t.unsaved && t.id !== next.activeId)
            .sort((a, b) => a.lastUsed - b.lastUsed)
            .slice(0, excess)
            .map((t) => t.id),
        )
        if (gone.size > 0) {
          closed = remember(closed, tabs, gone)
          tabs = tabs.filter((t) => !gone.has(t.id))
        }
      }
      return {
        activeId: next.activeId,
        closed,
        tabs: settleLive(tabs, next.activeId, keepLive),
        groups: withoutEmptyGroups(next.groups, tabs),
      }
    }

    const use = (tabs: SessionTab[], id: string): SessionTab[] =>
      tabs.map((t) => (t.id === id ? { ...t, live: true, lastUsed: clock++ } : t))

    const unfold = (groups: TabGroup[], tab: SessionTab | undefined) => {
      const groupId = tab ? groupIdOf(tab) : null
      if (!groups.some((g) => g.id === groupId && g.collapsed)) return groups
      return groups.map((g) => (g.id === groupId ? { ...g, collapsed: false } : g))
    }

    return {
      tabs: [first],
      groups: [],
      activeId: first.id,
      closed: [],
      limits: {
        maxTabs: options.maxTabs ?? 20,
        keepLive: options.keepLive ?? 5,
      },

      add: (input, { activate = true, afterId, index } = {}) => {
        const id = nextTabId()
        set((state) => {
          const groupId =
            input.groupId && state.groups.some((g) => g.id === input.groupId)
              ? input.groupId
              : null
          const tab: SessionTab = {
            ...input,
            groupId,
            id,
            live: activate,
            // A tab opened in the background is newer than every other but the one on screen.
            lastUsed: clock++,
          }
          const after = afterId
            ? state.tabs.findIndex((t) => t.id === afterId)
            : -1
          const at = index ?? (after === -1 ? state.tabs.length : after + 1)
          const tabs = [...state.tabs]
          tabs.splice(Math.max(1, at), 0, tab)
          return settle({
            closed: state.closed,
            groups: activate ? unfold(state.groups, tab) : state.groups,
            activeId: activate ? id : state.activeId,
            tabs: arrange(tabs),
          })
        })
        return id
      },

      activate: (id) =>
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || id === state.activeId) return state
          return settle({
            closed: state.closed,
            groups: unfold(state.groups, tab),
            activeId: id,
            tabs: use(state.tabs, id),
          })
        }),

      update: (id, patch) =>
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab) return state
          const keys = Object.keys(patch) as Array<keyof typeof patch>
          if (keys.every((k) => tab[k] === patch[k])) return state
          const tabs = state.tabs.map((t) =>
            t.id === id ? { ...t, ...patch } : t,
          )
          // Saved work no longer needs its page kept.
          return "unsaved" in patch
            ? settle({ ...state, tabs })
            : { tabs }
        }),

      remove: (ids, { remember: keep = true } = {}) =>
        set((state) => {
          const gone = new Set(
            state.tabs.filter((t) => !t.home && ids.includes(t.id)).map((t) => t.id),
          )
          if (gone.size === 0) return state
          let tabs = state.tabs.filter((t) => !gone.has(t.id))
          let activeId = state.activeId
          if (gone.has(activeId)) {
            activeId = [...tabs].sort((a, b) => b.lastUsed - a.lastUsed)[0]!.id
            tabs = use(tabs, activeId)
          }
          return settle({
            closed: keep ? remember(state.closed, state.tabs, gone) : state.closed,
            groups: unfold(
              state.groups,
              tabs.find((t) => t.id === activeId),
            ),
            activeId,
            tabs,
          })
        }),

      takeClosed: (index = 0) => {
        const tab = get().closed[index]
        if (!tab) return null
        set((state) => ({ closed: state.closed.filter((t) => t !== tab) }))
        return tab
      },

      setPinned: (id, pinned) =>
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.home || Boolean(tab.pinned) === pinned) return state
          const rest = state.tabs.filter((t) => t.id !== id)
          const lastPinned = rest.filter((t) => t.pinned).length
          rest.splice(lastPinned, 0, { ...tab, pinned, groupId: null })
          return settle({ ...state, tabs: arrange(rest) })
        }),

      move: (id, toIndex, moveOptions) =>
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.home) return state
          const rest = state.tabs.filter((t) => t.id !== id)
          const pinnedCount = rest.filter((t) => t.pinned).length
          // Pinned tabs move among themselves, the others after them.
          const low = tab.pinned ? 1 : pinnedCount
          const high = tab.pinned ? pinnedCount : rest.length
          const target = Math.min(Math.max(toIndex, low), high)
          const groupId =
            !tab.pinned && moveOptions && "groupId" in moveOptions
              ? (moveOptions.groupId ?? null)
              : (tab.groupId ?? null)
          rest.splice(target, 0, { ...tab, groupId })
          const tabs = normalizeTabs(rest)
          return { tabs, groups: withoutEmptyGroups(state.groups, tabs) }
        }),

      setLimits: (limits) =>
        set((state) => {
          const next = { ...state.limits, ...limits }
          if (
            next.maxTabs === state.limits.maxTabs &&
            next.keepLive === state.limits.keepLive
          ) {
            return state
          }
          // Applied from the next change on: lowering a limit closes nothing by itself.
          return { limits: next }
        }),

      createGroup: (input = {}) => {
        const id = nextGroupId()
        const members = new Set(input.ids ?? [])
        set((state) => {
          const tabs = normalizeTabs(
            state.tabs.map((t) =>
              members.has(t.id) && !t.pinned ? { ...t, groupId: id } : t,
            ),
          )
          const group: TabGroup = {
            id,
            title: input.title ?? "Group",
            color: input.color,
            collapsed: false,
          }
          return { tabs, groups: withoutEmptyGroups([...state.groups, group], tabs) }
        })
        return id
      },

      updateGroup: (groupId, patch) =>
        set((state) => {
          if (!state.groups.some((g) => g.id === groupId)) return state
          const groups = state.groups.map((g) =>
            g.id === groupId ? { ...g, ...patch } : g,
          )
          const active = state.tabs.find((t) => t.id === state.activeId)
          if (!patch.collapsed || !active || groupIdOf(active) !== groupId) {
            return { groups }
          }
          // A folded group must not hide the page on screen: show the last tab outside it.
          const outside = state.tabs
            .filter((t) => groupIdOf(t) !== groupId)
            .sort((a, b) => b.lastUsed - a.lastUsed)[0]!
          return settle({
            closed: state.closed,
            groups,
            activeId: outside.id,
            tabs: use(state.tabs, outside.id),
          })
        }),

      removeGroup: (groupId) =>
        set((state) => ({
          groups: state.groups.filter((g) => g.id !== groupId),
          tabs: state.tabs.map((t) =>
            t.groupId === groupId ? { ...t, groupId: null } : t,
          ),
        })),

      setGroup: (id, groupId) =>
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.pinned || (tab.groupId ?? null) === groupId) return state
          if (groupId !== null && !state.groups.some((g) => g.id === groupId)) {
            return state
          }
          const tabs = normalizeTabs(
            state.tabs.map((t) => (t.id === id ? { ...t, groupId } : t)),
          )
          return { tabs, groups: withoutEmptyGroups(state.groups, tabs) }
        }),

      hydrate: (snapshot) =>
        set((state) => {
          const groupIds = new Set(snapshot.groups.map((g) => g.id))
          const seen = new Set<string>(["home"])
          const restored: SessionTab[] = []
          for (const t of snapshot.tabs) {
            if (t.home || seen.has(t.id)) continue
            seen.add(t.id)
            restored.push({
              ...t,
              home: undefined,
              groupId: t.groupId && groupIds.has(t.groupId) ? t.groupId : null,
              live: false,
              unsaved: false,
              lastUsed: clock++,
            })
          }
          const saved = snapshot.tabs.find((t) => t.home)
          const home: SessionTab = {
            ...state.tabs[0]!,
            ...(saved && saved.key === state.tabs[0]!.key ? { href: saved.href } : {}),
            live: false,
          }
          const tabs = [home, ...restored]
          const activeId = tabs.some((t) => t.id === snapshot.activeId)
            ? snapshot.activeId
            : home.id
          return settle({
            closed: state.closed,
            groups: unfold(snapshot.groups, tabs.find((t) => t.id === activeId)),
            activeId,
            tabs: use(arrange(tabs), activeId),
          })
        }),

      reset: () => {
        const home = homeTab()
        set({ tabs: [home], groups: [], activeId: home.id, closed: [] })
      },
    }
  })
}

export type TabSessionStore = ReturnType<typeof createTabSessionStore>

/** What is worth saving of a session: the strip, never the pages. Blank tabs are left out. */
export function snapshotTabSession(
  state: TabSessionState,
  version = 1,
): TabSessionSnapshot {
  return {
    version,
    activeId: state.activeId,
    groups: state.groups,
    tabs: state.tabs
      .filter((t) => !t.blank)
      .map(({ id, key, href, title, iconKey, home, pinned, groupId, runs }) => ({
        id,
        key,
        href,
        title,
        iconKey,
        home,
        pinned,
        groupId,
        runs,
      })),
  }
}

/** A saved session, or null when it is missing, broken or from another version. */
export function parseTabSession(
  raw: string | null,
  version = 1,
): TabSessionSnapshot | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<TabSessionSnapshot> | null
    if (!value || value.version !== version || !Array.isArray(value.groups)) return null
    if (!Array.isArray(value.tabs) || typeof value.activeId !== "string") return null
    const sound = value.tabs.every(
      (t) =>
        typeof t?.id === "string" &&
        typeof t.key === "string" &&
        typeof t.href === "string" &&
        typeof t.title === "string",
    )
    return sound ? (value as TabSessionSnapshot) : null
  } catch {
    return null
  }
}
