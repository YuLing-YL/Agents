import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import { serializeDraftSegments, type DraftSegment } from '../../lib/chat-drafts';

export interface RichMentionInputHandle {
  focus: () => void;
  insertMention: (agentId: string, name: string) => void;
  setSegments: (segments: DraftSegment[]) => void;
  clear: () => void;
}

interface RichMentionInputProps {
  placeholder: string;
  initialSegments?: DraftSegment[];
  hasContent: boolean;
  onChange: (payload: {
    segments: DraftSegment[];
    text: string;
    mentionedAgentIds: string[];
  }) => void;
  onMentionQueryChange: (query: string | null) => void;
  onKeyDownSpecial: (e: React.KeyboardEvent<HTMLDivElement>) => boolean;
  onSubmit: () => void;
}

function createMentionSpan(agentId: string, name: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.mentionId = agentId;
  span.dataset.mentionName = name;
  span.className =
    'inline-flex items-center rounded-md bg-[#07c160]/15 px-1.5 py-0.5 mx-0.5 text-[12px] font-medium text-[#07c160] select-none align-baseline';
  span.textContent = `@${name}`;
  return span;
}

function isMentionElement(node: Node | null): node is HTMLSpanElement {
  return Boolean(
    node &&
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).dataset?.mentionId,
  );
}

function extractSegmentsFromDom(root: HTMLElement): DraftSegment[] {
  const raw: DraftSegment[] = [];

  const pushText = (txt: string) => {
    if (!txt) return;
    const prev = raw[raw.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += txt;
    } else {
      raw.push({ type: 'text', text: txt });
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText((node.textContent || '').replace(/\u00a0/g, ' '));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    if (el.dataset.mentionId) {
      const name =
        el.dataset.mentionName || (el.textContent || '').replace(/^@/, '');
      raw.push({
        type: 'mention',
        agentId: el.dataset.mentionId,
        name,
      });
      return;
    }

    if (el.tagName === 'BR') {
      pushText('\n');
      return;
    }

    const isBlock = el !== root && /^(DIV|P|LI)$/.test(el.tagName);
    if (isBlock && raw.length > 0) {
      const prev = raw[raw.length - 1];
      if (!(prev.type === 'text' && prev.text.endsWith('\n'))) {
        pushText('\n');
      }
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };

  walk(root);

  // Drop single trailing newline caused by browser sentinel <br> when empty
  if (raw.length === 1 && raw[0].type === 'text' && raw[0].text === '\n') {
    return [];
  }
  return raw;
}

export const RichMentionInput = forwardRef<
  RichMentionInputHandle,
  RichMentionInputProps
>(function RichMentionInput(
  {
    placeholder,
    initialSegments,
    hasContent,
    onChange,
    onMentionQueryChange,
    onKeyDownSpecial,
    onSubmit,
  },
  ref,
) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const savedRangeRef = useRef<Range | null>(null);

  const emitDomChange = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const segments = extractSegmentsFromDom(el);
    const { text, mentionedAgentIds } = serializeDraftSegments(segments);
    onChange({ segments, text, mentionedAgentIds });
  }, [onChange]);

  const checkMentionTrigger = useCallback(() => {
    const el = editorRef.current;
    if (!el || composingRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      onMentionQueryChange(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!el.contains(range.startContainer)) return;
    savedRangeRef.current = range.cloneRange();

    if (!range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) {
      onMentionQueryChange(null);
      return;
    }

    const before = (range.startContainer.textContent || '').slice(
      0,
      range.startOffset,
    );
    const match = before.match(/@([^\s@]*)$/);
    if (match) {
      onMentionQueryChange(match[1]);
    } else {
      onMentionQueryChange(null);
    }
  }, [onMentionQueryChange]);

  const applySegmentsToDom = useCallback((segments: DraftSegment[]) => {
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = '';
    for (const seg of segments) {
      if (seg.type === 'text') {
        const parts = seg.text.split('\n');
        parts.forEach((part, idx) => {
          if (part) {
            el.appendChild(document.createTextNode(part));
          }
          if (idx < parts.length - 1) {
            el.appendChild(document.createElement('br'));
          }
        });
      } else {
        el.appendChild(createMentionSpan(seg.agentId, seg.name));
      }
    }
    savedRangeRef.current = null;
  }, []);

  useEffect(() => {
    if (initialSegments) {
      applySegmentsToDom(initialSegments);
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        editorRef.current?.focus();
      },
      clear: () => {
        const el = editorRef.current;
        if (!el) return;
        el.innerHTML = '';
        savedRangeRef.current = null;
        onMentionQueryChange(null);
      },
      setSegments: (segments: DraftSegment[]) => {
        applySegmentsToDom(segments);
        onMentionQueryChange(null);
      },
      insertMention: (agentId: string, name: string) => {
        const el = editorRef.current;
        if (!el) return;
        el.focus();

        const sel = window.getSelection();
        let range: Range | null = null;
        if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
          range = sel.getRangeAt(0);
        } else if (
          savedRangeRef.current &&
          el.contains(savedRangeRef.current.startContainer)
        ) {
          range = savedRangeRef.current;
        }

        const pill = createMentionSpan(agentId, name);
        const spaceNode = document.createTextNode(' ');

        if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
          const textNode = range.startContainer as Text;
          const full = textNode.textContent || '';
          const cursor = range.startOffset;
          const before = full.slice(0, cursor);
          const after = full.slice(cursor);
          const match = before.match(/@([^\s@]*)$/);

          if (match) {
            const prefix = before.slice(0, before.length - match[0].length);
            const parent = textNode.parentNode || el;
            if (prefix) {
              parent.insertBefore(document.createTextNode(prefix), textNode);
            }
            parent.insertBefore(pill, textNode);
            const suffixNode = document.createTextNode(
              after ? (after.startsWith(' ') ? after : ` ${after}`) : ' ',
            );
            parent.insertBefore(suffixNode, textNode);
            parent.removeChild(textNode);

            const nextRange = document.createRange();
            nextRange.setStart(suffixNode, 1);
            nextRange.collapse(true);
            sel?.removeAllRanges();
            sel?.addRange(nextRange);
            savedRangeRef.current = nextRange.cloneRange();
            emitDomChange();
            onMentionQueryChange(null);
            return;
          }
        }

        if (range) {
          range.deleteContents();
          range.insertNode(spaceNode);
          range.insertNode(pill);
          const nextRange = document.createRange();
          nextRange.setStartAfter(spaceNode);
          nextRange.collapse(true);
          sel?.removeAllRanges();
          sel?.addRange(nextRange);
          savedRangeRef.current = nextRange.cloneRange();
        } else {
          el.appendChild(pill);
          el.appendChild(spaceNode);
          const nextRange = document.createRange();
          nextRange.setStartAfter(spaceNode);
          nextRange.collapse(true);
          sel?.removeAllRanges();
          sel?.addRange(nextRange);
          savedRangeRef.current = nextRange.cloneRange();
        }

        emitDomChange();
        onMentionQueryChange(null);
      },
    }),
    [applySegmentsToDom, emitDomChange, onMentionQueryChange],
  );

  const removePillNode = (pill: HTMLElement, trailingSpace?: Node | null) => {
    const el = editorRef.current;
    if (!el) return;
    const sel = window.getSelection();
    const nextRange = document.createRange();

    const prevSibling = pill.previousSibling;
    pill.parentNode?.removeChild(pill);
    if (trailingSpace && trailingSpace.parentNode) {
      trailingSpace.parentNode.removeChild(trailingSpace);
    }

    if (prevSibling && prevSibling.nodeType === Node.TEXT_NODE) {
      nextRange.setStart(prevSibling, (prevSibling.textContent || '').length);
    } else if (prevSibling) {
      nextRange.setStartAfter(prevSibling);
    } else {
      nextRange.setStart(el, 0);
    }
    nextRange.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(nextRange);
    savedRangeRef.current = nextRange.cloneRange();

    emitDomChange();
    checkMentionTrigger();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const native = e.nativeEvent;
    if (
      composingRef.current ||
      native.isComposing ||
      native.keyCode === 229 ||
      (e.key === 'Enter' && Date.now() - lastCompositionEndAtRef.current < 80)
    ) {
      return;
    }

    if (onKeyDownSpecial(e)) {
      return;
    }

    if (e.key === 'Backspace') {
      const sel = window.getSelection();
      const el = editorRef.current;
      if (sel && sel.rangeCount > 0 && el) {
        const range = sel.getRangeAt(0);
        if (range.collapsed) {
          if (range.startContainer.nodeType === Node.TEXT_NODE) {
            const textNode = range.startContainer as Text;
            const prev = textNode.previousSibling;
            const val = textNode.textContent || '';
            if (range.startOffset === 0 && isMentionElement(prev)) {
              e.preventDefault();
              removePillNode(prev);
              return;
            }
            if (
              range.startOffset === 1 &&
              (val === ' ' || val === '\u00a0') &&
              isMentionElement(prev)
            ) {
              e.preventDefault();
              removePillNode(prev, textNode);
              return;
            }
          } else if (
            range.startContainer === el &&
            range.startOffset > 0
          ) {
            const prevNode = el.childNodes[range.startOffset - 1] || null;
            if (isMentionElement(prevNode)) {
              e.preventDefault();
              removePillNode(prevNode);
              return;
            }
            if (
              prevNode &&
              prevNode.nodeType === Node.TEXT_NODE &&
              (prevNode.textContent === ' ' || prevNode.textContent === '\u00a0') &&
              isMentionElement(prevNode.previousSibling)
            ) {
              e.preventDefault();
              removePillNode(prevNode.previousSibling, prevNode);
              return;
            }
          }
        }
      }
    }

    if (e.key === 'Delete') {
      const sel = window.getSelection();
      const el = editorRef.current;
      if (sel && sel.rangeCount > 0 && el) {
        const range = sel.getRangeAt(0);
        if (range.collapsed) {
          if (range.startContainer.nodeType === Node.TEXT_NODE) {
            const textNode = range.startContainer as Text;
            const val = textNode.textContent || '';
            if (
              range.startOffset === val.length &&
              isMentionElement(textNode.nextSibling)
            ) {
              e.preventDefault();
              removePillNode(textNode.nextSibling);
              return;
            }
          } else if (range.startContainer === el) {
            const nextNode = el.childNodes[range.startOffset] || null;
            if (isMentionElement(nextNode)) {
              e.preventDefault();
              removePillNode(nextNode);
              return;
            }
          }
        }
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSubmit();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const plain = e.clipboardData.getData('text/plain');
    if (!plain) return;

    const sel = window.getSelection();
    const el = editorRef.current;
    if (!sel || !el) return;

    const range =
      sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)
        ? sel.getRangeAt(0)
        : null;

    const frag = document.createDocumentFragment();
    const lines = plain.split(/\r?\n/);
    let lastNode: Node | null = null;
    lines.forEach((line, idx) => {
      if (line) {
        const tn = document.createTextNode(line);
        frag.appendChild(tn);
        lastNode = tn;
      }
      if (idx < lines.length - 1) {
        const br = document.createElement('br');
        frag.appendChild(br);
        lastNode = br;
      }
    });

    if (range) {
      range.deleteContents();
      range.insertNode(frag);
      if (lastNode) {
        const nextRange = document.createRange();
        if ((lastNode as Node).nodeType === Node.TEXT_NODE) {
          nextRange.setStart(
            lastNode,
            ((lastNode as Node).textContent || '').length,
          );
        } else {
          nextRange.setStartAfter(lastNode);
        }
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        savedRangeRef.current = nextRange.cloneRange();
      }
    } else {
      el.appendChild(frag);
    }

    emitDomChange();
    checkMentionTrigger();
  };

  return (
    <div className="relative">
      {!hasContent && (
        <div
          className="pointer-events-none absolute inset-0 text-[13.5px] leading-relaxed select-none"
          style={{ color: 'var(--text-muted)' }}
        >
          {placeholder}
        </div>
      )}
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        onInput={() => {
          if (composingRef.current) return;
          emitDomChange();
          checkMentionTrigger();
        }}
        onKeyUp={(e) => {
          if (composingRef.current) return;
          if (
            e.key === 'ArrowDown' ||
            e.key === 'ArrowUp' ||
            e.key === 'Enter' ||
            e.key === 'Tab' ||
            e.key === 'Escape'
          ) {
            return;
          }
          checkMentionTrigger();
        }}
        onMouseUp={() => checkMentionTrigger()}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          lastCompositionEndAtRef.current = Date.now();
          emitDomChange();
          checkMentionTrigger();
        }}
        className="min-h-[68px] max-h-40 w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent text-[13.5px] leading-relaxed outline-none"
        style={{ color: 'var(--text-primary)' }}
      />
    </div>
  );
});
