import { createBrowserHistory, createHistory } from "@tanstack/react-router"
import type { AnyRouter, HistoryLocation, RouterHistory } from "@tanstack/react-router"

import {
  createTabSessionStore,
  parseTabSession,
  snapshotTabSession,
} from "@live-tabs/core"
import type {
  SessionTab,
  SessionTabInput,
  StorageLike,
  TabSessionLimits,
  TabSessionStore,
} from "@live-tabs/core"

/** What an address is, as far as tabs are concerned. */
export type TabTarget = {
  /** One tab per key: "/customers/42" and "/customers/42/orders" may share one. */
  key: string
  /**
   * The plain address of the thing. Asking for it while its tab is open shows
   * the tab as it was left; any other address moves that tab there. Defaults
   * to `key`.
   */
  entry?: string
  title?: string
  iconKey?: string
  /**
   * Keep the page running while another tab is on screen, instead of putting
   * it to sleep. For a page that cannot survive its effects stopping: a rich
   * text editor, a live collaboration session, a call. Such a page should
   * ignore window-wide keys while `useTabActive()` is false.
   */
  runs?: boolean
  /** A starting page: the first page opened from it takes its tab's place. */
  blank?: boolean
}

export type CloseAnswer = "keep" | "discard" | "save"

export type TabWorkspaceOptions = Partial<TabSessionLimits> & {
  /**
   * Makes a tab's router. Pass `history` to `createRouter` and share one route
   * tree between tabs; everything the route tree declares (layouts, guards,
   * error and not-found screens) applies in every tab.
   */
  createRouter: (history: RouterHistory, tabId: string) => AnyRouter
  /** The tab that is always there. */
  home: SessionTabInput
  /** Sorts addresses into tabs. Default: one tab per pathname. */
  identify?: (href: string) => TabTarget
  /** Whether an address belongs in a tab. Default: every address does. */
  inScope?: (href: string) => boolean
  /** Goes to an address outside the tabs. Default: a page load. */
  leave?: (href: string, options: { replace: boolean }) => void
  /**
   * Asked before tabs with unsaved work close. The tab is on screen by then.
   * Default: the browser's own question.
   */
  confirmClose?: (tabs: SessionTab[]) => Promise<CloseAnswer> | CloseAnswer
  /** Warn on reload and browser tab close while any tab has unsaved work. Default true. */
  warnOnUnload?: boolean | (() => boolean)
  /** Keeps the strip over reloads (never the pages). Off by default. */
  persist?: { key: string; storage?: StorageLike; version?: number }
  /** Every page in the one tab on screen, as if there were no tabs. */
  single?: boolean
  /** The browser's history; replace it in tests. */
  history?: RouterHistory
}

export type UnsavedWork = {
  /** Saves it. Return false (or throw) when it could not be saved. */
  save?: () => Promise<unknown> | unknown
}

export type TabWorkspace = {
  /** Tabs, groups, active tab, closed tabs. A Zustand hook. */
  store: TabSessionStore
  /** Shows an address in its tab, opening one if needed. */
  open: (href: string, options?: { background?: boolean; duplicate?: boolean }) => void
  /**
   * For a navigation started inside `tabId`: true when it belongs to another
   * tab (or none) and was carried out there, false when the tab itself should
   * navigate. The tab's own history already does this; call it first only to
   * skip the router's work.
   */
  redirect: (tabId: string, href: string, options?: { replace?: boolean }) => boolean
  activate: (id: string) => void
  /** Closes tabs, asking about unsaved work first. False when kept open. */
  close: (ids: string | string[]) => Promise<boolean>
  /** Opens the last closed tab again, or the one at `index` of `closed`. */
  reopen: (index?: number) => void
  duplicate: (id: string) => void
  /** Opens a tab whose first navigation decides what it is. */
  openBlank: (href: string, title: string) => void
  setSingle: (single: boolean) => void
  routerFor: (id: string) => AnyRouter
  /** Marks work in a tab as unsaved until the returned function is called. */
  holdUnsaved: (tabId: string, token: unknown, work: UnsavedWork) => () => void
  /** True while any tab has unsaved work. */
  hasUnsaved: () => boolean
  /** Closes everything without asking and forgets it: sign-out, account switch. */
  reset: () => void
  destroy: () => void
  /** @internal A tab came on screen. */
  tabShown: (id: string) => void
  /** @internal Its page has finished registering what is unsaved. */
  tabSettled: (id: string) => void
}

/** Names the tab in a browser history entry, so Back finds it again. */
const TAB = "__liveTab"

type TabRecord = {
  id: string
  location: HistoryLocation
  history: RouterHistory
  router: AnyRouter | null
}

type Held = { work: UnsavedWork; stale: boolean }

type LocationState = Record<string, unknown> & {
  __TSR_index?: number
  [TAB]?: string
}

function parse(href: string, state: unknown): HistoryLocation {
  const hashAt = href.indexOf("#")
  const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt)
  const searchAt = beforeHash.indexOf("?")
  return {
    href,
    pathname: searchAt === -1 ? beforeHash : beforeHash.slice(0, searchAt),
    search: searchAt === -1 ? "" : beforeHash.slice(searchAt),
    hash: hashAt === -1 ? "" : href.slice(hashAt),
    state: (state ?? { __TSR_index: 0 }) as HistoryLocation["state"],
  }
}

const pathOf = (href: string): string => parse(href, null).pathname

const defaultIdentify = (href: string): TabTarget => {
  const key = pathOf(href)
  return { key, title: key.split("/").filter(Boolean).pop() ?? key }
}

/**
 * Tabs that are separate places: each has its own router, address, layouts and
 * page state, and pages that are not on screen are put to sleep instead of
 * running on behind it.
 *
 * The address bar and the browser's Back and Forward follow the person: one
 * step per page visited, whichever tab it was in.
 */
export function createTabWorkspace(options: TabWorkspaceOptions): TabWorkspace {
  const browser = options.history ?? createBrowserHistory()
  const identify = options.identify ?? defaultIdentify
  const inScope = options.inScope ?? (() => true)
  const leave =
    options.leave ??
    ((href, { replace }) =>
      replace ? window.location.replace(href) : window.location.assign(href))
  const store = createTabSessionStore(options)
  const records = new Map<string, TabRecord>()
  const unsaved = new Map<string, Map<unknown, Held>>()
  let single = options.single ?? false

  // How the next change of tab is written to the browser's history.
  let entry: "push" | "replace" | "none" = "push"
  // True while this module writes, so its own changes are not read back as the person's.
  let writing = false

  const find = (id: string) => store.getState().tabs.find((t) => t.id === id)
  const isActive = (id: string) => store.getState().activeId === id

  /** The most recently used tab that shows `key`. */
  const byKey = (key: string): SessionTab | undefined =>
    store
      .getState()
      .tabs.filter((t) => t.key === key)
      .sort((a, b) => b.lastUsed - a.lastUsed)[0]

  const write = (how: "push" | "replace", href: string, state: unknown, id: string) => {
    writing = true
    try {
      browser[how](href, { ...(state as object), [TAB]: id }, { ignoreBlocker: true })
    } finally {
      writing = false
    }
  }

  const withEntry = (how: typeof entry, change: () => void) => {
    const before = entry
    entry = how
    try {
      change()
    } finally {
      entry = before
    }
  }

  // ── Records ────────────────────────────────────────────────────────────────

  const commit = (record: TabRecord, how: "push" | "replace", href: string, state: unknown) => {
    if (isActive(record.id)) {
      write(how, href, state, record.id)
      record.location = browser.location
    } else {
      // Not on screen: it moves on its own and leaves the address bar alone.
      record.location = parse(href, state)
    }
    store.getState().update(record.id, { href: record.location.href })
  }

  const createRecord = (tab: SessionTab): TabRecord => {
    let blockers: Array<Parameters<RouterHistory["block"]>[0]> = []
    const step = (move: () => void) => () => {
      if (isActive(tab.id)) move()
    }
    // Made in two steps: the history reads the record's location as it is created.
    const record = { id: tab.id, location: parse(tab.href, null), router: null } as TabRecord
    const base = createHistory({
      getLocation: () => record.location,
      getLength: () => browser.length,
      pushState: (href, state) => commit(record, "push", href, state),
      replaceState: (href, state) => commit(record, "replace", href, state),
      go: (n) => step(() => browser.go(n))(),
      back: step(() => browser.back()),
      forward: step(() => browser.forward()),
      createHref: (href) => browser.createHref(href),
      flush: () => browser.flush(),
      getBlockers: () => blockers,
      setBlockers: (next) => {
        blockers = next
      },
      // Back and Forward arrive through the browser's history.
      notifyOnIndexChange: false,
    })
    const guarded =
      (how: "push" | "replace"): RouterHistory["push"] =>
      (href, state, navigateOptions) => {
        if (!redirect(tab.id, href, { replace: how === "replace" })) {
          base[how](href, state, navigateOptions)
          return
        }
        // Carried out in another tab: this router stays where it is, and its navigation is over.
        if (records.has(tab.id)) base.notify({ type: "REPLACE" })
      }
    record.history = Object.create(base, {
      // Read live: a tab can be pointed elsewhere while its router is not listening.
      location: { get: () => record.location },
      push: { value: guarded("push") },
      replace: { value: guarded("replace") },
    }) as RouterHistory
    records.set(tab.id, record)
    return record
  }

  const recordOf = (id: string): TabRecord | null => {
    const known = records.get(id)
    if (known) return known
    const tab = find(id)
    return tab ? createRecord(tab) : null
  }

  // ── Opening ────────────────────────────────────────────────────────────────

  /** Points a tab at an address before it is shown. */
  const place = (tab: SessionTab, href: string, state?: unknown) => {
    const record = recordOf(tab.id)!
    if (record.location.href === href) return
    record.location = parse(href, state ?? record.location.state)
    store.getState().update(tab.id, { href })
  }

  const show = (tab: SessionTab, href: string, target: TabTarget) => {
    const plain = href === (target.entry ?? target.key)
    // Moving a tab to another page would drop what is unsaved in this one.
    const safe = !tab.unsaved || pathOf(href) === pathOf(tab.href)
    if (!plain && safe) {
      if (isActive(tab.id)) {
        recordOf(tab.id)!.history.push(href)
        return
      }
      place(tab, href)
    }
    store.getState().activate(tab.id)
  }

  const add = (
    href: string,
    target: TabTarget,
    how: { activate?: boolean; afterId?: string; index?: number; from?: SessionTabInput } = {},
  ) =>
    store.getState().add(
      {
        title: target.title ?? target.key,
        iconKey: target.iconKey,
        runs: target.runs,
        blank: target.blank,
        ...how.from,
        key: target.key,
        href,
      },
      how,
    )

  const redirect: TabWorkspace["redirect"] = (tabId, href, { replace = false } = {}) => {
    if (!inScope(href)) {
      // A page that is not on screen never takes the person out of the tabs.
      if (isActive(tabId)) leave(href, { replace })
      return true
    }
    if (single) return false
    const tab = find(tabId)
    if (!tab) return true
    const target = identify(href)
    if (target.key === tab.key) return false

    const active = isActive(tabId)
    const other = byKey(target.key)
    // A page may turn into another one; it is never dropped for one that is open already while it holds unsaved work.
    const takesPlace =
      (replace || tab.blank === true) && !tab.home && !(other && tab.unsaved)
    if (!other && takesPlace) {
      store.getState().update(tabId, {
        key: target.key,
        title: target.title ?? target.key,
        iconKey: target.iconKey,
        runs: target.runs,
        blank: target.blank ?? false,
      })
      return false
    }
    withEntry(takesPlace ? "replace" : "push", () => {
      if (!other) add(href, target, { activate: active })
      else if (active) show(other, href, target)
      if (takesPlace) store.getState().remove([tabId], { remember: false })
    })
    return true
  }

  const open: TabWorkspace["open"] = (href, { background = false, duplicate = false } = {}) => {
    if (!inScope(href)) return leave(href, { replace: false })
    const { activeId } = store.getState()
    if (single) {
      void routerFor(activeId).navigate({ href } as never)
      return
    }
    const target = identify(href)
    const other = duplicate ? undefined : byKey(target.key)
    if (!other) add(href, target, { activate: !background })
    else if (!background) show(other, href, target)
  }

  const routerFor = (id: string): AnyRouter => {
    const record = recordOf(id)
    if (!record) throw new Error(`live-tabs: there is no tab "${id}"`)
    record.router ??= options.createRouter(record.history, id)
    return record.router
  }

  // ── Unsaved work ───────────────────────────────────────────────────────────

  const markUnsaved = (id: string) => {
    const held = unsaved.get(id)
    if (held && held.size === 0) unsaved.delete(id)
    store.getState().update(id, { unsaved: Boolean(held && held.size > 0) })
  }

  const holdUnsaved: TabWorkspace["holdUnsaved"] = (tabId, token, work) => {
    const held = unsaved.get(tabId) ?? new Map<unknown, Held>()
    unsaved.set(tabId, held)
    const mine: Held = { work, stale: false }
    held.set(token, mine)
    markUnsaved(tabId)
    return () => {
      if (held.get(token) !== mine) return
      // Going to sleep runs the page's cleanups too: the work is still there.
      const tab = find(tabId)
      if (tab && !tab.runs && !isActive(tabId)) {
        mine.stale = true
        return
      }
      held.delete(token)
      markUnsaved(tabId)
    }
  }

  const tabSettled = (id: string) => {
    const held = unsaved.get(id)
    if (!held) return
    for (const [token, work] of held) if (work.stale) held.delete(token)
    markUnsaved(id)
  }

  /** Awake again, a page may turn out to be saved already (it saved while asleep). */
  const wake = async (id: string) => {
    if (isActive(id)) return
    store.getState().activate(id)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const saveAll = async (id: string): Promise<boolean> => {
    for (const { work } of [...(unsaved.get(id)?.values() ?? [])]) {
      if (!work.save) return false
      try {
        if ((await work.save()) === false) return false
      } catch {
        return false
      }
    }
    return true
  }

  const ask =
    options.confirmClose ??
    ((tabs: SessionTab[]): CloseAnswer =>
      window.confirm(
        tabs.length === 1
          ? `"${tabs[0]!.title}" has unsaved changes. Close it without saving?`
          : `${tabs.length} tabs have unsaved changes. Close them without saving?`,
      )
        ? "discard"
        : "keep")

  let asking = false
  const close: TabWorkspace["close"] = async (ids) => {
    const wanted = (typeof ids === "string" ? [ids] : ids).filter((id) => {
      const tab = find(id)
      return tab && !tab.home
    })
    const dirty = () =>
      store.getState().tabs.filter((t) => t.unsaved && wanted.includes(t.id))
    if (dirty().length > 0) {
      if (asking) return false
      asking = true
      try {
        await wake(dirty()[0]!.id)
        const pending = dirty()
        if (pending.length > 0) {
          const answer = await ask(pending)
          if (answer === "keep") return false
          if (answer === "save") {
            for (const tab of pending) {
              await wake(tab.id)
              if (!(await saveAll(tab.id))) return false
            }
          }
        }
      } finally {
        asking = false
      }
    }
    withEntry("replace", () => store.getState().remove(wanted))
    return true
  }

  // ── The browser's history ──────────────────────────────────────────────────

  const land = (location: HistoryLocation) => {
    const id = (location.state as LocationState | undefined)?.[TAB]
    const target = identify(location.href)
    const tab =
      (id ? find(id) : undefined) ??
      (single ? find(store.getState().activeId) : byKey(target.key))
    withEntry("none", () => {
      if (!tab) {
        const { activeId } = store.getState()
        const added = add(location.href, target)
        if (activeId !== added) recordOf(added)!.location = location
        return
      }
      const record = recordOf(tab.id)!
      const moved = record.location.href !== location.href
      record.location = location
      if (moved) store.getState().update(tab.id, { href: location.href })
      store.getState().activate(tab.id)
      // Awake already: tell its router. A tab that wakes up looks for itself (tabShown).
      if (record.history.subscribers.size > 0) record.history.notify({ type: "GO", index: 0 })
    })
  }

  let lastIndex = (browser.location.state as LocationState | undefined)?.__TSR_index ?? 0

  const unsubscribeBrowser = browser.subscribe(({ location, action }) => {
    const state = location.state as LocationState | undefined
    const index = state?.__TSR_index ?? 0
    const back = index < lastIndex
    lastIndex = index
    if (writing) return
    if (!inScope(location.href)) {
      leave(location.href, { replace: true })
      return
    }
    if (action.type === "PUSH" || action.type === "REPLACE") {
      // The page itself wrote to window.history: it is the active tab that moved.
      const { activeId } = store.getState()
      const record = recordOf(activeId)
      if (!record) return
      // Its entry is named after the tab like every other, so Back finds it.
      write("replace", location.href, location.state, activeId)
      record.location = browser.location
      store.getState().update(activeId, { href: location.href })
      if (record.history.subscribers.size > 0) record.history.notify(action)
      return
    }
    // Back over a page whose tab was closed: go on to one that is still open.
    if (back && index > 0 && state?.[TAB] && !find(state[TAB]) && !byKey(identify(location.href).key)) {
      browser.back()
      return
    }
    land(location)
  })

  const unsubscribeStore = store.subscribe((state, previous) => {
    if (state.activeId !== previous.activeId && entry !== "none") {
      const record = recordOf(state.activeId)
      if (record) write(entry, record.location.href, record.location.state, record.id)
    }
    if (state.tabs === previous.tabs) return
    const tabs = new Map(state.tabs.map((t) => [t.id, t]))
    for (const [id, record] of records) {
      const tab = tabs.get(id)
      if (!tab) {
        records.delete(id)
        unsaved.delete(id)
      } else if (!tab.live) {
        record.router = null
      }
    }
  })

  // ── Reload ─────────────────────────────────────────────────────────────────

  const persist = options.persist
  const storage = persist?.storage ?? (persist ? safeSessionStorage() : null)
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const saveNow = () => {
    clearTimeout(saveTimer)
    saveTimer = undefined
    try {
      storage?.setItem(
        persist!.key,
        JSON.stringify(snapshotTabSession(store.getState(), persist!.version)),
      )
    } catch {
      // Storage full or blocked: the tabs work, they are just not remembered.
    }
  }

  if (persist && storage) {
    try {
      const saved = parseTabSession(storage.getItem(persist.key), persist.version)
      if (saved) withEntry("none", () => store.getState().hydrate(saved))
    } catch {
      // As above.
    }
  }
  if (inScope(browser.location.href)) {
    land(browser.location)
    const { activeId } = store.getState()
    write("replace", browser.location.href, browser.location.state, activeId)
    recordOf(activeId)!.location = browser.location
  }

  const unsubscribeSave = persist
    ? store.subscribe(() => {
        clearTimeout(saveTimer)
        saveTimer = setTimeout(saveNow, 250)
      })
    : () => {}
  const onPageHide = () => {
    if (saveTimer !== undefined) saveNow()
  }

  const hasUnsaved = () => store.getState().tabs.some((t) => t.unsaved)
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    const { warnOnUnload = true } = options
    const warn = typeof warnOnUnload === "function" ? warnOnUnload() : warnOnUnload
    if (!warn || !hasUnsaved()) return
    event.preventDefault()
    event.returnValue = ""
  }
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", onBeforeUnload)
    window.addEventListener("pagehide", onPageHide)
  }

  return {
    store,
    open,
    redirect,
    activate: (id) => store.getState().activate(id),
    close,
    reopen: (index) => {
      const tab = store.getState().takeClosed(index)
      if (!tab) return
      const target = { ...identify(tab.href), key: tab.key }
      const other = byKey(tab.key)
      if (other) show(other, tab.href, target)
      else add(tab.href, target, { index: tab.index, from: tab })
    },
    duplicate: (id) => {
      const tab = find(id)
      if (!tab) return
      add(
        tab.href,
        { key: tab.key },
        {
          afterId: id,
          from: {
            key: tab.key,
            href: tab.href,
            title: tab.title,
            iconKey: tab.iconKey,
            groupId: tab.groupId,
            runs: tab.runs,
          },
        },
      )
    },
    openBlank: (href, title) => {
      const other = store.getState().tabs.find((t) => t.blank)
      if (other) store.getState().activate(other.id)
      else store.getState().add({ ...identify(href), key: `blank:${href}`, href, title, blank: true })
    },
    setSingle: (next) => {
      if (next === single) return
      single = next
      const { tabs, activeId } = store.getState()
      if (single) {
        withEntry("replace", () =>
          store.getState().remove(
            tabs.filter((t) => t.id !== activeId && !t.unsaved).map((t) => t.id),
            { remember: false },
          ),
        )
        return
      }
      // Tabs again: what the one tab shows moves to a tab of its own.
      const tab = find(activeId)!
      const target = identify(tab.href)
      if (target.key === tab.key) return
      if (tab.home) {
        store.getState().update(tab.id, { title: options.home.title })
        place(tab, options.home.href)
        withEntry("replace", () => add(tab.href, target))
      } else {
        store.getState().update(tab.id, {
          key: target.key,
          title: target.title ?? target.key,
          iconKey: target.iconKey,
          runs: target.runs,
        })
      }
    },
    routerFor,
    holdUnsaved,
    hasUnsaved,
    reset: () => {
      unsaved.clear()
      records.clear()
      withEntry("none", () => store.getState().reset())
      // The address of a page that is gone would bring it back on reload.
      if (inScope(browser.location.href)) {
        const home = recordOf(store.getState().activeId)!
        write("replace", home.location.href, home.location.state, home.id)
        home.location = browser.location
      }
      clearTimeout(saveTimer)
      saveTimer = undefined
      try {
        if (persist) storage?.removeItem(persist.key)
      } catch {
        // As above.
      }
    },
    destroy: () => {
      unsubscribeBrowser()
      unsubscribeStore()
      unsubscribeSave()
      if (saveTimer !== undefined) saveNow()
      if (typeof window !== "undefined") {
        window.removeEventListener("beforeunload", onBeforeUnload)
        window.removeEventListener("pagehide", onPageHide)
      }
      browser.destroy()
    },
    tabShown: (id) => {
      const record = records.get(id)
      if (!record?.router) return
      const { router, location } = record
      if (router.latestLocation.publicHref !== location.href) {
        void router.load()
      }
    },
    tabSettled,
  }
}

function safeSessionStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage
  } catch {
    return null
  }
}
