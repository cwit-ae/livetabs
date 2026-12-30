import type { WorkspaceTab } from "./store"

/**
 * A named container for tabs in the strip. Groups are session UI state: they
 * carry no routing meaning, and a tab belongs to at most one.
 */
export type TabGroup = {
  id: string
  title: string
  /** Free-form — the bar sets it as `--live-tabs-group-color`. */
  color?: string
  collapsed: boolean
}

let groupCounter = 0

export function nextGroupId(): string {
  groupCounter += 1
  return `ltg_${groupCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/** The two fields grouping reads, shared by path-keyed and id-keyed tabs. */
export type GroupableTab = Pick<WorkspaceTab, "pinned" | "groupId">

/** A tab's effective group. Pinned tabs are never grouped. */
export function groupIdOf(tab: GroupableTab): string | null {
  return tab.pinned ? null : (tab.groupId ?? null)
}

/**
 * Enforce the strip's one ordering invariant: each group's tabs occupy a
 * single contiguous run, positioned where that group's first member already
 * sat. Everything else keeps its relative order, so grouping a tab slides it
 * to its group rather than reshuffling the bar under the user.
 *
 * Deliberately *not* a "pinned tabs first" sort. Tab order without groups has
 * to stay exactly what it was before groups existed, and the pinned root is
 * seeded at index 0 and stays there on its own. With no groups in play this
 * function is an order-preserving copy.
 */
export function normalizeTabs<T extends GroupableTab>(tabs: T[]): T[] {
  const result: T[] = []
  const flushed = new Set<string>()

  for (const tab of tabs) {
    const groupId = groupIdOf(tab)
    if (groupId === null) {
      result.push(tab)
      continue
    }
    if (flushed.has(groupId)) continue
    flushed.add(groupId)
    for (const member of tabs) {
      if (groupIdOf(member) === groupId) result.push(member)
    }
  }

  return result
}

/** One run of the tab strip: a loose tab, or a group and its members. */
export type StripSegment<T extends GroupableTab = WorkspaceTab> =
  | { kind: "tab"; tab: T }
  | { kind: "group"; group: TabGroup; tabs: T[] }

/**
 * Chunk the flat tab list into what a bar actually renders. Tabs whose group
 * no longer exists degrade to loose tabs rather than vanishing.
 *
 * Use this to build a custom bar out of the headless primitives; the
 * batteries-included `<WorkspaceTabBar />` renders exactly these segments.
 */
export function buildStrip<T extends GroupableTab = WorkspaceTab>(
  tabs: T[],
  groups: TabGroup[],
): StripSegment<T>[] {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const segments: StripSegment<T>[] = []
  let current: { kind: "group"; group: TabGroup; tabs: T[] } | null = null

  for (const tab of tabs) {
    const groupId = groupIdOf(tab)
    const group = groupId === null ? undefined : byId.get(groupId)
    if (!group) {
      current = null
      segments.push({ kind: "tab", tab })
      continue
    }
    if (!current || current.group.id !== group.id) {
      current = { kind: "group", group, tabs: [] }
      segments.push(current)
    }
    current.tabs.push(tab)
  }

  return segments
}

/** Tabs hidden from the strip because their group is collapsed. */
export function isHiddenByCollapse(
  tab: GroupableTab,
  groups: TabGroup[],
): boolean {
  const groupId = groupIdOf(tab)
  if (groupId === null) return false
  return groups.find((g) => g.id === groupId)?.collapsed ?? false
}
