# Changelog

Per-package changelogs live alongside each package:

- [`@live-tabs/core`](./packages/core/CHANGELOG.md)
- [`@live-tabs/tanstack-router`](./packages/tanstack-router/CHANGELOG.md)
- [`@live-tabs/next`](./packages/next/CHANGELOG.md)
- [`@live-tabs/react-router`](./packages/react-router/CHANGELOG.md)

All packages are in one **fixed version group**, so they release together and
an adapter never drifts from the core it targets.

## 0.4.0

**Isolated tabs in `@live-tabs/tanstack-router`.** `createTabWorkspace` and
`<TabPages>` give every tab a router of its own, so params, search, layouts,
guards, loaders and error screens belong to the tab and a hidden tab can never
turn into another record. Pages off screen sleep (React `<Activity>`) unless
they ask to run. Includes unsaved-work protection, Back and Forward across
tabs, reopening, duplicating, pinning, blank tabs, reload persistence and a
single-tab mode. `<TabPages>` needs React 19.2 or later.

`@live-tabs/core` gains the matching id-keyed store, `createTabSessionStore`.
Everything that existed before is unchanged, and `@live-tabs/next` and
`@live-tabs/react-router` have no code changes.

## 0.3.0

**Keep-alive fixes in `@live-tabs/tanstack-router`.** A kept page now renders
from the first frame instead of after a deferred registration, and mounts
exactly once. Closing the active tab frees its page even if the router
re-renders before the URL changes. `useKeepAlive()` and the keep-alive context
are memoised, so they no longer re-render on every tab switch. The public API
is unchanged.

**`@live-tabs/react-router`, a React Router adapter.** This replaces the
"planned" row. It supports React Router 7 and 8 in data, declarative and
framework mode. Routes opt in with `handle: { keepAlive: true }`, and
`<KeepAliveOutlet />` replaces `<Outlet />`. Kept pages get React Router's
location and data contexts re-provided with their own values, so the standard
`useLocation` / `useParams` / `useLoaderData` stay correct while a page is
hidden. No other package's code changed: `@live-tabs/core`,
`@live-tabs/tanstack-router` and `@live-tabs/next` only gained doc lines and
the LICENSE attribution entry.

## 0.2.2

**Drag-to-reorder.** `moveTab(pathname, toIndex, options?)` on the store and
`useWorkspaceTabs()` reorders the strip, with `arrayMove` index semantics so a
drag library's from/to pair maps straight through. Pinned tabs stay anchored,
groups stay contiguous, and `options.groupId` lets a drop cross a group
boundary. Reordering never navigates and never remounts a kept page.

## Unreleased

**`@live-tabs/next` — a Next.js App Router adapter.** Client-side workspace
tabs with kept-alive pages, without taking over the Next router. Next keeps
owning navigation and the URL; live-tabs owns what the workspace area renders.
Paths you don't register keep rendering through Next untouched.

**Tab groups** in `@live-tabs/core`, inherited by every adapter. Create,
rename, recolour, collapse, expand, delete, and move tabs between groups.
Collapsing hides a group's tabs from the bar without unmounting their pages.

**Opt-in session persistence.** A `persist` prop restores the tab strip across
reloads — titles, order, groups, collapsed state. Page state is never restored,
because a kept-alive React subtree cannot be serialised; restored tabs are
flagged `restored` until visited so the difference is visible rather than
implied.

**The keep-alive engine was split.** Its router-agnostic half moved from
`@live-tabs/tanstack-router` into `@live-tabs/core` so both adapters share one
implementation. `@live-tabs/tanstack-router`'s public API is unchanged — same
17 exports, same names, same signatures.

**Idle eviction for inactive tabs.** Hidden tabs can now be released after an
idle timeout, so a long-lived workspace does not grow without bound. The tab
stays in the bar; only its subtree is freed, and revisiting remounts it fresh.
Off by default — silently discarding state is the opposite of what this library
is for, so it has to be asked for.

### Compatibility

No export was removed or renamed from any published package. The tab store
behaves identically to 0.1.0 for every pre-existing operation, checked by a
differential harness that runs the published build and the new build through
the same scenarios and diffs the results.

See each package's changelog for detail.
