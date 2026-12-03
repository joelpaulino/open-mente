/** Several notes on one passage (NB6b): a short list by where it was clicked, to open one. Esc or a click elsewhere closes it. */
export function NoteChoices({ at, onOpen, onClose }: { at: { x: number; y: number; notes: { id: number; label: string }[] } | null; onOpen: (noteId: number) => void; onClose: () => void }) {
  if (!at) return null;
  return (
    <>
      <div className="note-choices-backdrop" onClick={onClose} />
      <div
        className="note-choices panel"
        role="menu"
        aria-label="Notes on this passage"
        style={{ left: Math.max(8, Math.min(at.x, window.innerWidth - 300)), top: Math.max(8, Math.min(at.y + 12, window.innerHeight - 60 - at.notes.length * 56)), maxHeight: "calc(100vh - 16px)", overflowY: "auto" }}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      >
        <span className="hint">{at.notes.length} notes on this passage</span>
        {at.notes.map((n, i) => (
          <button
            key={n.id}
            type="button"
            role="menuitem"
            className="link"
            autoFocus={i === 0}
            onClick={() => {
              onClose();
              onOpen(n.id);
            }}
          >
            {n.label}
          </button>
        ))}
      </div>
    </>
  );
}
