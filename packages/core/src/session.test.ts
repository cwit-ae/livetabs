import { describe, expect, it } from "vitest"

import { createTabSessionStore, parseTabSession, snapshotTabSession } from "./session"
import type { TabSessionOptions } from "./session"

const make = (options: Partial<TabSessionOptions> = {}) =>
  createTabSessionStore({ home: { key: "/", href: "/", title: "Home" }, ...options })

const page = (n: number) => ({ key: `/p/${n}`, href: `/p/${n}`, title: `P${n}` })
const titles = (store: ReturnType<typeof make>) =>
  store.getState().tabs.map((t) => t.title)

describe("tab session store", () => {
  it("starts with a home tab that cannot be closed or moved", () => {
    const store = make()
    const one = store.getState().add(page(1))
    store.getState().remove(["home", one])
    expect(titles(store)).toEqual(["Home"])
    store.getState().add(page(2))
    store.getState().move("home", 1)
    expect(titles(store)).toEqual(["Home", "P2"])
  })

  it("lets one page be open twice", () => {
    const store = make()
    const first = store.getState().add(page(1))
    const second = store.getState().add(page(1), { afterId: first })
    expect(first).not.toBe(second)
    expect(titles(store)).toEqual(["Home", "P1", "P1"])
  })

  it("shows the tab used before when the one on screen closes", () => {
    const store = make()
    const one = store.getState().add(page(1))
    store.getState().add(page(2))
    const three = store.getState().add(page(3))
    store.getState().activate(one)
    store.getState().activate(three)
    store.getState().remove([three])
    expect(store.getState().activeId).toBe(one)
  })

  it("keeps only the last few pages mounted, plus unsaved ones", () => {
    const store = make({ keepLive: 1 })
    const ids = [1, 2, 3, 4].map((n) => {
      const id = store.getState().add(page(n))
      if (n === 1) store.getState().update(id, { unsaved: true })
      return id
    })
    const live = () => store.getState().tabs.filter((t) => t.live).map((t) => t.title)
    expect(live()).toEqual(["P1", "P3", "P4"])
    store.getState().update(ids[0]!, { unsaved: false })
    expect(live()).toEqual(["P3", "P4"])
  })

  it("leaves a full strip over its limit rather than close pinned or unsaved tabs", () => {
    const store = make({ maxTabs: 2 })
    const one = store.getState().add(page(1))
    store.getState().setPinned(one, true)
    const two = store.getState().add(page(2))
    store.getState().update(two, { unsaved: true })
    store.getState().add(page(3))
    expect(titles(store)).toEqual(["Home", "P1", "P2", "P3"])
    store.getState().add(page(4))
    expect(titles(store)).toEqual(["Home", "P1", "P2", "P4"])
    expect(store.getState().closed.map((t) => t.title)).toEqual(["P3"])
  })

  it("keeps pinned tabs together at the front", () => {
    const store = make()
    const [, two, three] = [1, 2, 3].map((n) => store.getState().add(page(n)))
    store.getState().setPinned(three!, true)
    expect(titles(store)).toEqual(["Home", "P3", "P1", "P2"])
    store.getState().move(two!, 0)
    expect(titles(store)).toEqual(["Home", "P3", "P2", "P1"])
    store.getState().setPinned(three!, false)
    expect(titles(store)).toEqual(["Home", "P3", "P2", "P1"])
  })

  it("never folds a group over the page on screen", () => {
    const store = make()
    const one = store.getState().add(page(1))
    const two = store.getState().add(page(2))
    const group = store.getState().createGroup({ title: "Mine", ids: [one, two] })
    store.getState().updateGroup(group, { collapsed: true })
    expect(store.getState().activeId).toBe("home")
    store.getState().activate(two)
    expect(store.getState().groups[0]!.collapsed).toBe(false)
  })

  it("drops a group with its last tab and brings a closed tab back where it was", () => {
    const store = make()
    const one = store.getState().add(page(1))
    store.getState().add(page(2))
    store.getState().createGroup({ ids: [one] })
    store.getState().remove([one])
    expect(store.getState().groups).toEqual([])
    const closed = store.getState().takeClosed()!
    expect(closed).toMatchObject({ title: "P1", index: 1 })
    store.getState().add(closed, { index: closed.index })
    expect(titles(store)).toEqual(["Home", "P1", "P2"])
    expect(store.getState().tabs[1]!.groupId).toBeNull()
  })

  it("saves the strip without pages or blank tabs, and restores it asleep", () => {
    const store = make()
    const one = store.getState().add(page(1))
    store.getState().update(one, { unsaved: true })
    store.getState().add({ ...page(2), blank: true })
    store.getState().activate(one)
    const raw = JSON.stringify(snapshotTabSession(store.getState()))
    const next = make()
    next.getState().hydrate(parseTabSession(raw)!)
    expect(titles(next)).toEqual(["Home", "P1"])
    expect(next.getState().activeId).toBe(one)
    expect(next.getState().tabs.map((t) => [t.live, Boolean(t.unsaved)])).toEqual([
      [false, false],
      [true, false],
    ])
  })

  it("refuses a broken or outdated snapshot", () => {
    expect(parseTabSession(null)).toBeNull()
    expect(parseTabSession("{")).toBeNull()
    expect(parseTabSession(JSON.stringify({ version: 2, tabs: [], groups: [], activeId: "home" }))).toBeNull()
    expect(
      parseTabSession(JSON.stringify({ version: 1, tabs: [{ id: 1 }], groups: [], activeId: "home" })),
    ).toBeNull()
  })
})
