import { useRef, useState } from "react";
import { LuEllipsisVertical } from "react-icons/lu";

/**
 * A row's lesser actions, behind a ⋮ at its end: the row keeps what is done often (Study,
 * Practice) and the rest is one click further. Esc or a click elsewhere closes it.
 */
export function RowMenu({ label, items }: { label: string; items: { label: string; hint?: string; onSelect: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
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
          <span className="row-menu-list panel" role="menu" aria-label={label} onKeyDown={(e) => e.key === "Escape" && close()}>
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
