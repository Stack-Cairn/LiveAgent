import { type ComponentProps, useEffect, useRef } from "react";
import { SidebarContent } from "../ui/sidebar";

const IDLE_ATTRIBUTE = "data-scroll-fade-idle";

/** Marks every `.scroll-fade` list inside `root` that has nothing to scroll.
 *
 * The fade is a scroll-driven animation. When a list that was scrolled stops
 * overflowing (a project collapses, history finishes loading shorter), the
 * scroll timeline goes inactive and Chromium keeps the animation at the last
 * progress it had, so the top band stays faded over rows that can no longer be
 * scrolled into view. The attribute switches the animation off for that state. */
function markIdleScrollFades(root: ParentNode) {
  for (const list of root.querySelectorAll<HTMLElement>(".scroll-fade")) {
    list.toggleAttribute(IDLE_ATTRIBUTE, list.scrollHeight <= list.clientHeight);
  }
}

/** The sidebar's content area; keeps its scroll-fade lists from holding a stale fade. */
export function ChatHistorySidebarScrollContent(props: ComponentProps<typeof SidebarContent>) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observed = new Set<Element>();
    const resizes = new ResizeObserver(schedule);
    function check() {
      frame = 0;
      if (!root) return;
      // Lists mount and unmount with the sidebar mode; follow whichever exist now.
      for (const list of root.querySelectorAll(".scroll-fade")) {
        if (observed.has(list)) continue;
        observed.add(list);
        resizes.observe(list);
      }
      markIdleScrollFades(root);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(check);
    }
    // Rows come and go without the list itself changing size.
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { childList: true, subtree: true });
    resizes.observe(root);
    check();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      mutations.disconnect();
      resizes.disconnect();
    };
  }, []);

  return <SidebarContent ref={rootRef} {...props} />;
}
