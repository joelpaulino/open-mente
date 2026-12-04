import { useEffect, useRef, useState } from "react";
import { LuEllipsisVertical } from "react-icons/lu";

/**
 * A row's lesser actions, behind a ⋮ at its end: the row keeps what is done often (Study,
 * Practice) and the rest is one click further. Esc or a click elsewhere closes it.
 */
export function RowMenu({ label, items }: { label: string; items: { label: string; hint?: string; onSelect: () => void }[] }) {
  /** Where the open menu sits in the window: under the button, or above it near the bottom. It floats over the list, whose box would cut it off. */
  const [at, setAt] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const open = at !== null;
  const button = useRef<HTMLButtonElement>(null);
  const setOpen = (now: boolean) => {
    const r = button.current?.getBoundingClientRect();
    if (!now || !r) return setAt(null);
    const right = Math.max(8, window.innerWidth - r.right);
    setAt(window.innerHeight - r.bottom < 60 + items.length * 64 ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 });
  };
  // The page scrolling under it would leave it behind: it closes.
  useEffect(() => {
    if (!open) return;
    const away = () => setAt(null);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [open]);
  if (!items.length) return null;
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <span className="row-menu">
      <button ref={button} type="button" className="icon-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <LuEllipsisVertical aria-hidden="true" />
      </button>
      {open && (
        <>
          <span className="row-menu-backdrop" onClick={close} />
          <span className="row-menu-list panel" role="menu" aria-label={label} style={at ?? undefined} onKeyDown={(e) => e.key === "Escape" && close()}>
            {items.map((item, i) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                autoFocus={i === 0}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
                {item.hint && <span className="hint">{item.hint}</span>}
              </button>
            ))}
          </span>
        </>
      )}
    </span>
  );
}
