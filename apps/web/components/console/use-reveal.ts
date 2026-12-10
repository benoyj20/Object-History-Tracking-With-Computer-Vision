"use client";

import { useEffect, useRef } from "react";

/*
 * Arms a block to assemble itself the first time it scrolls into view. The
 * server renders it complete; only a block that starts below the fold is
 * marked data-revealed="pending", then "true" when it arrives, and the
 * observer disconnects. Without JavaScript, or with reduced motion (the CSS
 * ignores the states), nothing is ever hidden.
 */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const block = ref.current;
    if (!block || typeof IntersectionObserver === "undefined") return;
    if (block.getBoundingClientRect().top < window.innerHeight * 0.9) return;
    block.dataset.revealed = "pending";
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          block.dataset.revealed = "true";
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -18% 0px" },
    );
    observer.observe(block);
    return () => observer.disconnect();
  }, []);

  return ref;
}
