import * as React from "react"
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { ComponentType, ReactNode } from "react"
import { RouterContextProvider, RouterProvider } from "@tanstack/react-router"

import type { SessionTab } from "@live-tabs/core"

import type { TabWorkspace } from "./workspace"

type TabContextValue = {
  workspace: TabWorkspace
  id: string
  portal: HTMLElement
  active: boolean
}

const TabContext = createContext<TabContextValue | null>(null)

// Read by name: older React versions, which the rest of this package supports, do not export it.
const Activity = (React as unknown as Record<string, unknown>)["Activity"] as
  | ComponentType<{ mode: "visible" | "hidden"; children: ReactNode }>
  | undefined

export type TabPagesProps = {
  workspace: TabWorkspace
  /** On the element around each page. */
  className?: string
}

/**
 * The open tabs' pages. The one on screen runs; the others keep their state,
 * typed text and DOM but no effects: no refetching, timers, listeners or
 * sockets until they are shown again.
 */
export function TabPages({ workspace, className }: TabPagesProps) {
  if (!Activity) throw new Error("live-tabs: <TabPages> needs React 19.2 or later")
  const tabs = workspace.store((s) => s.tabs)
  const activeId = workspace.store((s) => s.activeId)
  // In a fixed order: following the strip would move live DOM about on every drag.
  const live = tabs.filter((t) => t.live).sort((a, b) => (a.id < b.id ? -1 : 1))
  return (
    <>
      {live.map(({ id, runs }) => (
        <TabPage
          key={id}
          id={id}
          runs={runs === true}
          workspace={workspace}
          active={id === activeId}
          className={className}
        />
      ))}
    </>
  )
}

function TabPage({
  id,
  workspace,
  active,
  runs,
  className,
}: {
  id: string
  runs: boolean
  workspace: TabWorkspace
  active: boolean
  className?: string
}) {
  const [portal] = useState(() => {
    const element = document.createElement("div")
    element.setAttribute("data-live-tab-portal", id)
    return element
  })
  // React hides the page of a sleeping tab, but not what the page rendered elsewhere.
  useLayoutEffect(() => {
    portal.style.display = active ? "contents" : "none"
  }, [portal, active])
  useLayoutEffect(() => {
    document.body.append(portal)
    return () => portal.remove()
  }, [portal])

  const value = useMemo(
    () => ({ workspace, id, portal, active }),
    [workspace, id, portal, active],
  )
  const Boundary = Activity!
  return (
    <TabContext.Provider value={value}>
      <Boundary mode={active || runs ? "visible" : "hidden"}>
        <div
          data-live-tab={id}
          className={className}
          style={active ? undefined : { display: "none" }}
        >
          <RouterProvider router={workspace.routerFor(id)} />
          <TabShown workspace={workspace} id={id} active={active} />
        </div>
      </Boundary>
    </TabContext.Provider>
  )
}

/** After the page in the tree, so its effects run once the page's own have. */
function TabShown({
  workspace,
  id,
  active,
}: {
  workspace: TabWorkspace
  id: string
  active: boolean
}) {
  useLayoutEffect(() => {
    if (active) workspace.tabShown(id)
  }, [workspace, id, active])
  useEffect(() => {
    if (active) workspace.tabSettled(id)
  }, [workspace, id, active])
  return null
}

/** Lets a sidebar or top bar outside the pages use the router of the tab on screen. */
export function ActiveTabRouter({
  workspace,
  children,
}: {
  workspace: TabWorkspace
  children: ReactNode
}) {
  const activeId = workspace.store((s) => s.activeId)
  return (
    <RouterContextProvider router={workspace.routerFor(activeId)}>
      {children}
    </RouterContextProvider>
  )
}

/** The tab a component is in, or null outside tabs. */
export function useTab(): { id: string; workspace: TabWorkspace } | null {
  return useContext(TabContext)
}

const noStore = () => undefined

/**
 * False while another tab is on screen. Only a page kept running (`runs`) ever
 * sees it; use it to ignore window-wide keys. True outside tabs.
 */
export function useTabActive(): boolean {
  return useContext(TabContext)?.active ?? true
}

/** What the strip knows about the tab a component is in. */
export function useTabState(): SessionTab | undefined {
  const context = useContext(TabContext)
  const useStore = (context?.workspace.store ?? noStore) as (
    select: (state: { tabs: SessionTab[] }) => SessionTab | undefined,
  ) => SessionTab | undefined
  return useStore((s) => s.tabs.find((t) => t.id === context?.id))
}

/**
 * Where a dialog or menu should be portalled so it leaves the screen with its
 * tab. Null outside tabs: use `document.body` there.
 */
export function useTabPortal(): HTMLElement | null {
  return useContext(TabContext)?.portal ?? null
}

/** Names the tab once the page knows what it shows. */
export function useTabTitle(title: string | null | undefined): void {
  const { workspace, id } = useContext(TabContext) ?? {}
  useEffect(() => {
    if (workspace && id && title) workspace.store.getState().update(id, { title })
  }, [workspace, id, title])
}

/**
 * Tells the tab its page has unsaved work. The tab then stays mounted past
 * `keepLive`, asks before it closes, and can save on the way out through `save`.
 *
 * Off screen it still sleeps like any other page: an autosave that runs from an
 * effect or a timer stops until the tab is shown again, unless the page `runs`.
 */
export function useTabUnsaved(
  unsaved: boolean,
  save?: () => Promise<unknown> | unknown,
): void {
  const { workspace, id } = useContext(TabContext) ?? {}
  const token = useRef({})
  const latest = useRef(save)
  useLayoutEffect(() => {
    latest.current = save
  })
  const canSave = save !== undefined
  useEffect(() => {
    if (!workspace || !id || !unsaved) return
    return workspace.holdUnsaved(id, token.current, {
      save: canSave ? () => latest.current?.() : undefined,
    })
  }, [workspace, id, unsaved, canSave])
}
