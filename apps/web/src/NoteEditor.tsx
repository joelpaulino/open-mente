import { mergeAttributes, Node as TipTapNode } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Mention from "@tiptap/extension-mention";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState, type Editor, type NodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import katex from "katex";
import { useEffect, useRef, useState } from "react";
import { loadMathLive } from "./MathAnswer.tsx";
import { katexMacros } from "./MathText.tsx";

/** Something a note can link to with `@`: a concept or a resource of the notebook's goal. */
export interface NoteLink {
  /** "concept:<id>" or "resource:<id>". */
  id: string;
  label: string;
  kind: "concept" | "resource";
}

/** One pasted image, as stored in the note. Larger ones are scaled down first. */
const MAX_IMAGE_CHARS = 500_000;
const MAX_IMAGE_SIDE = 1400;

/** Read an image file as a data URL small enough to keep in a note (scaled down if needed). */
async function imageData(file: File): Promise<string | null> {
  const raw = await new Promise<string | null>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
    r.onerror = () => resolve(null);
    r.readAsDataURL(file);
  });
  if (!raw || raw.length <= MAX_IMAGE_CHARS) return raw;
  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const i = new window.Image();
    i.onload = () => resolve(i);
    i.onerror = () => resolve(null);
    i.src = raw;
  });
  if (!img) return null;
  for (const side of [MAX_IMAGE_SIDE, 1000, 700]) {
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = canvas.toDataURL("image/jpeg", 0.82);
    if (out.length <= MAX_IMAGE_CHARS) return out;
  }
  return null;
}

type MathField = HTMLElement & { value: string; getValue(format: "latex"): string; focus(): void };

/** A formula in a note: shown typeset; click it (or insert a new one) to edit it in the math editor. */
function MathView({ node, updateAttributes, deleteNode, editor, getPos }: NodeViewProps) {
  const tex = String(node.attrs.tex ?? "");
  const [editing, setEditing] = useState(tex === "");
  const host = useRef<HTMLSpanElement | null>(null);
  const done = useRef(false);

  useEffect(() => {
    if (!editing) return;
    let live = true;
    done.current = false;
    // `byKey`: finished with Enter or Escape, so typing carries on after the formula. Finished by
    // clicking elsewhere, the focus stays where the click put it.
    const finish = (mf: MathField, byKey: boolean) => {
      if (done.current || !live) return;
      done.current = true;
      const value = mf.getValue("latex").trim();
      if (!value) return deleteNode();
      updateAttributes({ tex: value });
      setEditing(false);
      const pos = getPos();
      if (byKey && typeof pos === "number") editor.chain().focus(pos + 1).run();
    };
    void loadMathLive()
      .then((ml) => {
        if (!live || !host.current) return;
        const mf = new ml.MathfieldElement() as unknown as MathField;
        mf.setAttribute("aria-label", "Formula");
        mf.setAttribute("math-virtual-keyboard-policy", "manual");
        mf.value = tex;
        mf.addEventListener("keydown", (e) => {
          const key = (e as KeyboardEvent).key;
          if (key === "Enter" || key === "Escape") {
            e.preventDefault();
            finish(mf, true);
          }
        });
        mf.addEventListener("blur", () => finish(mf, false));
        host.current.replaceChildren(mf);
        mf.focus();
        // And again once the editor has settled, in case it took the focus back.
        setTimeout(() => live && !done.current && document.activeElement !== mf && mf.focus(), 0);
      })
      .catch(() => live && setEditing(false));
    return () => {
      live = false;
    };
  }, [editing]);

  let html = "";
  try {
    html = katex.renderToString(tex, { throwOnError: false, macros: katexMacros() });
  } catch {
    html = "";
  }
  return (
    <NodeViewWrapper as="span" className={`note-math ${editing ? "editing" : ""}`} contentEditable={false}>
      {editing ? (
        <span ref={host} className="note-math-field" />
      ) : (
        <span role="button" tabIndex={-1} title="Edit formula" onClick={() => editor.isEditable && setEditing(true)} dangerouslySetInnerHTML={{ __html: html || "formula" }} />
      )}
    </NodeViewWrapper>
  );
}

const MathNode = TipTapNode.create({
  name: "math",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return { tex: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "span[data-math]", getAttrs: (el) => ({ tex: (el as HTMLElement).getAttribute("data-math") ?? "" }) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-math": node.attrs.tex }), `$${node.attrs.tex}$`];
  },
  renderText({ node }) {
    return `$${node.attrs.tex}$`;
  },
  addNodeView() {
    // Typing in the formula's own editor belongs to the formula, not to the note around it.
    return ReactNodeViewRenderer(MathView, { stopEvent: ({ event }) => (event.target as HTMLElement | null)?.closest?.("math-field") != null });
  },
});

/** The `@` list: a small menu under the caret, driven by the keyboard or the mouse. */
function linkSuggestion(links: () => NoteLink[]) {
  return {
    char: "@",
    items: ({ query }: { query: string }) => {
      const q = query.toLowerCase();
      return links()
        .filter((l) => l.label.toLowerCase().includes(q))
        .slice(0, 8);
    },
    render: () => {
      let el: HTMLDivElement | null = null;
      let items: NoteLink[] = [];
      let at = 0;
      let pick: (item: { id: string; label: string }) => void = () => {};
      const draw = () => {
        if (!el) return;
        el.replaceChildren(
          ...(items.length
            ? items.map((item, i) => {
                const b = document.createElement("button");
                b.type = "button";
                b.className = i === at ? "active" : "";
                const kind = document.createElement("span");
                kind.className = "muted";
                kind.textContent = item.kind === "concept" ? "Concept" : "Resource";
                b.append(item.label, kind);
                // Keep the editor's selection while choosing.
                b.addEventListener("mousedown", (e) => {
                  e.preventDefault();
                  pick({ id: item.id, label: item.label });
                });
                return b;
              })
            : [Object.assign(document.createElement("p"), { className: "hint", textContent: "No concept or resource by that name." })]),
        );
      };
      type Props = { items: NoteLink[]; command: (item: { id: string; label: string }) => void; clientRect?: (() => DOMRect | null) | null };
      const place = (props: Props) => {
        const r = props.clientRect?.();
        if (!el || !r) return;
        el.style.left = `${Math.min(r.left, window.innerWidth - 300)}px`;
        el.style.top = `${r.bottom + 6}px`;
      };
      const update = (props: Props) => {
        items = props.items;
        at = Math.min(at, Math.max(0, items.length - 1));
        pick = props.command;
        draw();
        place(props);
      };
      return {
        onStart: (props: Props) => {
          el = document.createElement("div");
          el.className = "note-links";
          document.body.append(el);
          at = 0;
          update(props);
        },
        onUpdate: update,
        onKeyDown: ({ event }: { event: KeyboardEvent }) => {
          if (event.key === "Escape") {
            el?.remove();
            el = null;
            return true;
          }
          if (!items.length) return false;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            at = (at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
            draw();
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const item = items[at]!;
            pick({ id: item.id, label: item.label });
            return true;
          }
          return false;
        },
        onExit: () => {
          el?.remove();
          el = null;
        },
      };
    },
  };
}

function Toolbar({ editor, onImage, canLink }: { editor: Editor; onImage: (file: File) => void; canLink: boolean }) {
  // Re-read on every change of selection or content, so the pressed buttons follow the caret.
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullets: e.isActive("bulletList"),
      numbers: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      code: e.isActive("codeBlock"),
    }),
  });
  const file = useRef<HTMLInputElement | null>(null);
  const b = (label: string, title: string, active: boolean, run: () => void, className = "") => (
    <button type="button" className={`${active ? "active" : ""} ${className}`} title={title} aria-label={title} aria-pressed={active} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {label}
    </button>
  );
  return (
    <div className="note-toolbar" role="toolbar" aria-label="Formatting">
      {b("B", "Bold", on.bold, () => editor.chain().focus().toggleBold().run(), "tb-bold")}
      {b("I", "Italic", on.italic, () => editor.chain().focus().toggleItalic().run(), "tb-italic")}
      {b("Heading", "Heading", on.h2, () => editor.chain().focus().toggleHeading({ level: 2 }).run())}
      {b("Subheading", "Subheading", on.h3, () => editor.chain().focus().toggleHeading({ level: 3 }).run())}
      {b("• List", "Bulleted list", on.bullets, () => editor.chain().focus().toggleBulletList().run())}
      {b("1. List", "Numbered list", on.numbers, () => editor.chain().focus().toggleOrderedList().run())}
      {b("Quote", "Quote", on.quote, () => editor.chain().focus().toggleBlockquote().run())}
      {b("Code", "Code block", on.code, () => editor.chain().focus().toggleCodeBlock().run())}
      {b("∑ Formula", "Insert a formula", false, () => editor.chain().focus().insertContent({ type: "math", attrs: { tex: "" } }).run())}
      {b("Image", "Insert an image", false, () => file.current?.click())}
      {canLink && b("@ Link", "Link a concept or resource", false, () => editor.chain().focus().insertContent("@").run())}
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImage(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}

/**
 * The note editor (NB1, D53): a visual editor, so nobody needs Markdown. A toolbar and the usual
 * shortcuts; `@` links a concept or resource as a chip; formulas are edited in the math editor;
 * images can be pasted, dropped or chosen. `onChange` gets the document after every edit.
 */
export default function NoteEditor({ doc, links, onChange, autoFocus = false }: { doc: Record<string, unknown>; links: NoteLink[]; onChange: (doc: Record<string, unknown>) => void; autoFocus?: boolean }) {
  const linksRef = useRef(links);
  linksRef.current = links;
  const changed = useRef(onChange);
  changed.current = onChange;
  const [problem, setProblem] = useState<string | null>(null);
  const editorRef = useRef<Editor | null>(null);

  async function addImage(file: File) {
    setProblem(null);
    const src = await imageData(file);
    if (!src) return setProblem("That image couldn't be added (too large, or not an image).");
    editorRef.current?.chain().focus().setImage({ src, alt: file.name }).run();
  }
  const images = (list: FileList | undefined | null) => [...(list ?? [])].filter((f) => f.type.startsWith("image/"));

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false, autolink: true } }),
      Placeholder.configure({ placeholder: "Write a note… Type @ to link a concept or resource." }),
      Image.configure({ allowBase64: true, inline: false }),
      MathNode,
      Mention.configure({
        HTMLAttributes: { class: "note-chip" },
        renderText: ({ node }) => String(node.attrs.label ?? ""),
        renderHTML: ({ options, node }) => ["span", mergeAttributes({ "data-type": "mention", "data-kind": String(node.attrs.id ?? "").split(":")[0] }, options.HTMLAttributes), String(node.attrs.label ?? "")],
        suggestion: linkSuggestion(() => linksRef.current),
      }),
    ],
    content: doc,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      attributes: { class: "note-body", "aria-label": "Note" },
      handlePaste: (_view, event) => {
        const files = images(event.clipboardData?.files);
        if (!files.length) return false;
        files.forEach((f) => void addImage(f));
        return true;
      },
      handleDrop: (_view, event) => {
        const files = images((event as DragEvent).dataTransfer?.files);
        if (!files.length) return false;
        event.preventDefault();
        files.forEach((f) => void addImage(f));
        return true;
      },
    },
    onUpdate: ({ editor: e }) => changed.current(e.getJSON() as Record<string, unknown>),
  });
  editorRef.current = editor;

  if (!editor) return null;
  return (
    <div className="note-editor">
      <Toolbar editor={editor} onImage={(f) => void addImage(f)} canLink={links.length > 0} />
      {problem && <p className="error-text">{problem}</p>}
      <EditorContent editor={editor} />
    </div>
  );
}
