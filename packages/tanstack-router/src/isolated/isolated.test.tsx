import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import {
  Link,
  Outlet,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router"

import {
  ActiveTabRouter,
  TabPages,
  createTabWorkspace,
  useTabActive,
  useTabPortal,
  useTabTitle,
  useTabUnsaved,
} from "."
import type { TabWorkspace, TabWorkspaceOptions } from "."

const log: string[] = []
const saved: string[] = []
let saveResult = true

function Record() {
  const { id } = useParams({ strict: false }) as { id: string }
  const [text, setText] = useState("")
  const portal = useTabPortal()
  const navigate = useNavigate()
  const active = useTabActive()
  useTabTitle(`Record ${id}`)
  useTabUnsaved(text !== "", () => {
    saved.push(`${id}:${text}`)
    if (saveResult) setText("")
    return saveResult
  })
  useEffect(() => {
    log.push(`run ${id}`)
    return () => {
      log.push(`stop ${id}`)
    }
  }, [id])
  return (
    <div>
      <h1>record {id}</h1>
      <input data-testid={`text-${id}`} value={text} onChange={(e) => setText(e.target.value)} />
      <span data-testid={`active-${id}`}>{String(active)}</span>
      <Link to={"/records/$id/history" as never} params={{ id } as never}>
        history {id}
      </Link>
      <button onClick={() => void navigate({ to: "/" as never })}>home from {id}</button>
      <button onClick={() => void navigate({ to: "/records/9" as never, replace: true })}>
        replace {id}
      </button>
      {portal && createPortal(<div data-testid={`dialog-${id}`}>dialog {id}</div>, portal)}
    </div>
  )
}

const root = createRootRoute({ component: Outlet })
const guard = createRoute({
  getParentRoute: () => root,
  id: "guard",
  component: () => (
    <section data-testid="guard">
      <Outlet />
    </section>
  ),
})
const home = createRoute({
  getParentRoute: () => guard,
  path: "/",
  component: () => (
    <div>
      <h1>home page</h1>
      {["1", "2", "3"].map((id) => (
        <Link key={id} to={"/records/$id" as never} params={{ id } as never}>
          open {id}
        </Link>
      ))}
    </div>
  ),
})
const record = createRoute({ getParentRoute: () => guard, path: "/records/$id", component: Record })
const history = createRoute({
  getParentRoute: () => guard,
  path: "/records/$id/history",
  component: () => <h1>history page</h1>,
})
const editor = createRoute({ getParentRoute: () => guard, path: "/edit/$id", component: Record })
const blank = createRoute({
  getParentRoute: () => guard,
  path: "/blank",
  component: () => <Link to={"/records/7" as never}>choose 7</Link>,
})
const routeTree = root.addChildren([
  guard.addChildren([home, record, history, editor, blank]),
])

const identify = (href: string) => {
  const path = href.split(/[?#]/)[0]!
  const match = /^\/(records|edit)\/([^/]+)/.exec(path)
  return match
    ? { key: match[0], title: match[2], runs: match[1] === "edit" }
    : { key: path, title: path }
}

function ShellPath() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  return <output data-testid="shell">{path}</output>
}

let workspace: TabWorkspace
const start = async (options: Partial<TabWorkspaceOptions> = {}) => {
  workspace = createTabWorkspace({
    createRouter: (h) => createRouter({ routeTree, history: h }),
    home: { key: "/", href: "/", title: "Home" },
    identify,
    ...options,
  })
  render(
    <>
      <ActiveTabRouter workspace={workspace}>
        <ShellPath />
      </ActiveTabRouter>
      <TabPages workspace={workspace} />
    </>,
  )
  await settle()
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))))
const run = async (change: () => unknown) => {
  await act(async () => void (await change()))
  await settle()
}
/** jsdom moves through its history in its own time: wait for it to say so. */
const travel = (direction: "back" | "forward") =>
  run(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true })
        window.history[direction]()
      }),
  )
const click = (name: string) => run(() => fireEvent.click(screen.getByText(name)))
const type = (id: string, value: string) =>
  run(() => fireEvent.change(screen.getByTestId(`text-${id}`), { target: { value } }))
const titles = () => workspace.store.getState().tabs.map((t) => t.title)
const activeTitle = () => {
  const { tabs, activeId } = workspace.store.getState()
  return tabs.find((t) => t.id === activeId)!.title
}
const tabId = (title: string) => workspace.store.getState().tabs.find((t) => t.title === title)!.id

beforeEach(() => {
  log.length = 0
  saved.length = 0
  saveResult = true
  window.sessionStorage.clear()
  window.history.replaceState(null, "", "/")
})
afterEach(() => workspace?.destroy())

describe("isolated tabs", () => {
  it("opens every page in a tab of its own and never the same page twice", async () => {
    await start()
    await click("open 1")
    expect(titles()).toEqual(["Home", "Record 1"])
    expect(window.location.pathname).toBe("/records/1")
    await click("home from 1")
    expect(activeTitle()).toBe("Home")
    await click("open 1")
    expect(titles()).toEqual(["Home", "Record 1"])
    expect(activeTitle()).toBe("Record 1")
  })

  it("keeps each tab's own record and typed text", async () => {
    await start()
    await click("open 1")
    await type("1", "for one")
    await run(() => workspace.open("/records/2"))
    expect((screen.getByTestId("text-1") as HTMLInputElement).value).toBe("for one")
    expect((screen.getByTestId("text-2") as HTMLInputElement).value).toBe("")
    await run(() => workspace.activate(tabId("Record 1")))
    expect(screen.getByText("record 1")).toBeVisible()
    expect((screen.getByTestId("text-1") as HTMLInputElement).value).toBe("for one")
  })

  it("renders the layouts around the page in every tab", async () => {
    await start()
    await click("open 1")
    await run(() => workspace.open("/records/2"))
    expect(screen.getAllByTestId("guard")).toHaveLength(3)
  })

  it("puts a page off screen to sleep and wakes it on return", async () => {
    await start()
    await click("open 1")
    expect(log).toEqual(["run 1"])
    await run(() => workspace.open("/records/2"))
    expect(log).toEqual(["run 1", "stop 1", "run 2"])
    await run(() => workspace.activate(tabId("Record 1")))
    expect(log).toEqual(["run 1", "stop 1", "run 2", "stop 2", "run 1"])
  })

  it("keeps a page running off screen when asked, and tells it", async () => {
    await start()
    await run(() => workspace.open("/edit/5"))
    await run(() => workspace.open("/records/2"))
    expect(log).toEqual(["run 5", "run 2"])
    expect(screen.getByTestId("active-5").textContent).toBe("false")
    expect(screen.getByText("record 5")).not.toBeVisible()
  })

  it("takes a tab's dialogs off the screen with it", async () => {
    await start()
    await click("open 1")
    expect(screen.getByTestId("dialog-1")).toBeVisible()
    await run(() => workspace.open("/records/2"))
    expect(screen.getByTestId("dialog-1")).not.toBeVisible()
    await run(() => workspace.close(tabId("Record 1")))
    expect(screen.queryByTestId("dialog-1")).toBeNull()
  })

  it("moves within a tab when the address belongs to it", async () => {
    await start()
    await click("open 1")
    await click("history 1")
    expect(titles()).toHaveLength(2)
    expect(window.location.pathname).toBe("/records/1/history")
    // Its plain address, asked for from elsewhere, shows it as it was left.
    await run(() => workspace.open("/"))
    await click("open 1")
    expect(window.location.pathname).toBe("/records/1/history")
    // A different address moves it there.
    await run(() => workspace.open("/"))
    await run(() => workspace.open("/records/1?tab=files"))
    expect(window.location.href).toContain("/records/1?tab=files")
    expect(screen.getByText("record 1")).toBeVisible()
    expect(titles()).toHaveLength(2)
  })

  it("steps Back and Forward through the pages visited, across tabs", async () => {
    await start()
    await click("open 1")
    await run(() => workspace.open("/records/2"))
    await travel("back")
    expect(activeTitle()).toBe("Record 1")
    await travel("back")
    expect(activeTitle()).toBe("Home")
    await travel("forward")
    expect(activeTitle()).toBe("Record 1")
    expect(window.location.pathname).toBe("/records/1")
    expect(screen.getByText("record 1")).toBeVisible()
  })

  it("goes Back within a tab before leaving it", async () => {
    await start()
    await click("open 1")
    await click("history 1")
    await travel("back")
    expect(screen.getByText("record 1")).toBeVisible()
    expect(activeTitle()).toBe("Record 1")
  })

  it("follows writes the page makes to window.history itself", async () => {
    await start()
    await click("open 1")
    await run(() => window.history.replaceState(null, "", "/records/1?q=x"))
    const { tabs } = workspace.store.getState()
    expect(tabs[1]!.href).toBe("/records/1?q=x")
    await run(() => workspace.open("/"))
    await travel("back")
    expect(activeTitle()).toBe("Record 1")
  })

  it("lets a replace take the tab's place", async () => {
    await start()
    await click("open 1")
    await click("replace 1")
    expect(titles()).toEqual(["Home", "Record 9"])
    expect(window.location.pathname).toBe("/records/9")
    await travel("back")
    expect(activeTitle()).toBe("Home")
  })

  it("turns a blank tab into the page chosen in it", async () => {
    await start()
    await run(() => workspace.openBlank("/blank", "New tab"))
    expect(titles()).toEqual(["Home", "New tab"])
    await click("choose 7")
    expect(titles()).toEqual(["Home", "Record 7"])
    await run(() => workspace.openBlank("/blank", "New tab"))
    await click("choose 7")
    expect(titles()).toEqual(["Home", "Record 7"])
  })

  it("knows a blank tab by its address after a reload", async () => {
    window.history.replaceState(null, "", "/blank")
    await start({
      identify: (href) => ({ ...identify(href), blank: href.startsWith("/blank") }),
    })
    expect(titles()).toEqual(["Home", "/blank"])
    await click("choose 7")
    expect(titles()).toEqual(["Home", "Record 7"])
  })

  it("never drops unsaved work for a page that is open already", async () => {
    await start()
    await run(() => workspace.open("/records/9"))
    await run(() => workspace.open("/records/1"))
    await type("1", "unsaved")
    await click("replace 1")
    expect(titles()).toEqual(["Home", "Record 9", "Record 1"])
    expect(screen.getByText("record 9")).toBeVisible()
  })

  it("shows the active tab's router to the shell", async () => {
    await start()
    await click("open 1")
    expect(screen.getByTestId("shell").textContent).toBe("/records/1")
    await run(() => workspace.activate("home"))
    expect(screen.getByTestId("shell").textContent).toBe("/")
  })

  it("sleeps past the limit and mounts afresh on the next visit", async () => {
    await start({ keepLive: 1 })
    for (const id of ["1", "2", "3"]) await run(() => workspace.open(`/records/${id}`))
    expect(screen.queryByText("record 1")).toBeNull()
    await run(() => workspace.activate(tabId("Record 1")))
    expect(screen.getByText("record 1")).toBeVisible()
  })

  it("closes the least recently used tab past the limit, never pinned or unsaved ones", async () => {
    await start({ maxTabs: 4 })
    await run(() => workspace.open("/records/1"))
    await type("1", "unsaved")
    await run(() => workspace.open("/records/2"))
    await run(() => workspace.store.getState().setPinned(tabId("Record 2"), true))
    await run(() => workspace.open("/records/3"))
    await run(() => workspace.open("/records/4"))
    expect(titles()).toEqual(["Home", "Record 2", "Record 1", "Record 4"])
    await run(() => workspace.reopen())
    expect(activeTitle()).toBe("Record 3")
  })

  describe("unsaved work", () => {
    it("asks before closing, on the tab itself, and stays open on keep", async () => {
      const confirmClose = vi.fn(async () => "keep" as const)
      await start({ confirmClose })
      await click("open 1")
      await type("1", "draft")
      await run(() => workspace.activate("home"))
      expect(workspace.hasUnsaved()).toBe(true)
      await run(() => workspace.close(tabId("Record 1")))
      expect(confirmClose).toHaveBeenCalledOnce()
      expect(activeTitle()).toBe("Record 1")
      expect((screen.getByTestId("text-1") as HTMLInputElement).value).toBe("draft")
    })

    it("saves and closes, or stays open when saving fails", async () => {
      await start({ confirmClose: () => "save" })
      await click("open 1")
      await type("1", "draft")
      saveResult = false
      await run(() => workspace.close(tabId("Record 1")))
      expect(titles()).toEqual(["Home", "Record 1"])
      saveResult = true
      await run(() => workspace.close(tabId("Record 1")))
      expect(saved).toEqual(["1:draft", "1:draft"])
      expect(titles()).toEqual(["Home"])
      expect(window.location.pathname).toBe("/")
    })

    it("closes clean tabs without asking", async () => {
      const confirmClose = vi.fn(() => "discard" as const)
      await start({ confirmClose })
      await click("open 1")
      await type("1", "x")
      await type("1", "")
      await run(() => workspace.close(tabId("Record 1")))
      expect(confirmClose).not.toHaveBeenCalled()
      expect(titles()).toEqual(["Home"])
    })

    it("keeps the page of an unsaved tab whatever the limit", async () => {
      await start({ keepLive: 0 })
      await click("open 1")
      await type("1", "draft")
      await run(() => workspace.open("/records/2"))
      await run(() => workspace.open("/records/3"))
      expect((screen.getByTestId("text-1") as HTMLInputElement).value).toBe("draft")
      expect(screen.queryByText("record 2")).toBeNull()
    })

    it("warns on reload while a sleeping tab has unsaved work", async () => {
      await start()
      await click("open 1")
      await type("1", "draft")
      await run(() => workspace.activate("home"))
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    })
  })

  it("brings the strip back after a reload, on the page in the address bar", async () => {
    await start({ persist: { key: "tabs" } })
    await click("open 1")
    await run(() => workspace.open("/records/2"))
    workspace.destroy()
    document.body.innerHTML = ""
    await start({ persist: { key: "tabs" } })
    expect(titles()).toEqual(["Home", "Record 1", "Record 2"])
    expect(activeTitle()).toBe("Record 2")
    expect(screen.queryByText("record 1")).toBeNull()
  })

  it("hands addresses outside the tabs over", async () => {
    const leave = vi.fn()
    await start({ inScope: (href) => !href.startsWith("/admin"), leave })
    await run(() => workspace.open("/admin/users"))
    expect(leave).toHaveBeenCalledWith("/admin/users", { replace: false })
    expect(titles()).toEqual(["Home"])
  })

  it("behaves like a plain app with single on, and splits up again", async () => {
    await start({ single: true })
    await click("open 1")
    expect(titles()).toHaveLength(1)
    expect(screen.getByText("record 1")).toBeVisible()
    await travel("back")
    expect(screen.getByText("home page")).toBeVisible()
    await click("open 2")
    await run(() => workspace.setSingle(false))
    expect(titles()).toEqual(["Home", "Record 2"])
    expect(activeTitle()).toBe("Record 2")
  })

  it("forgets everything on reset", async () => {
    await start({ persist: { key: "tabs" } })
    await click("open 1")
    await run(() => workspace.reset())
    expect(titles()).toEqual(["Home"])
    expect(window.sessionStorage.getItem("tabs")).toBeNull()
  })

  it("leaves no closed page in the address bar on reset", async () => {
    const history = createBrowserHistory()
    await start({ history })
    await click("open 1")
    await run(() => workspace.reset())
    expect(screen.getByText("home page")).toBeVisible()
    expect(history.location.href).toBe("/")
  })

  it("leaves an address outside the tabs alone on reset", async () => {
    const history = createBrowserHistory()
    await start({ history, inScope: (href) => !href.startsWith("/login"), leave: () => {} })
    await click("open 1")
    await run(() => history.push("/login"))
    await run(() => workspace.reset())
    expect(history.location.href).toBe("/login")
  })

  it("ignores Back from a page that is not on screen", async () => {
    await start({ history: createBrowserHistory() })
    await click("open 1")
    const first = tabId("Record 1")
    await run(() => workspace.open("/records/2"))
    await run(() => workspace.routerFor(first).history.back())
    expect(activeTitle()).toBe("Record 2")
  })
})
