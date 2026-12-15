type GlyphBox = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** Range and textarea selection both count UTF-16 units. Only visit grapheme boundaries. */
export function chatCaretOffset(
  text: string, x: number, y: number, firstTop: number, lineHeight: number,
  measure: (start: number, end: number) => GlyphBox,
): number {
  const target = Math.max(0, Math.floor((y - firstTop) / lineHeight));
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let line = 0;
  for (const { index, segment } of segments.segment(text)) {
    if (segment === "\n") {
      if (line === target) return index;
      line++;
      continue;
    }
    const box = measure(index, index + segment.length);
    // Use the centre of the glyph so fallback fonts (Thai, emoji) can have different ascents.
    line = Math.floor(((box.top + box.bottom) / 2 - firstTop) / lineHeight);
    if (line > target || (line === target && x < (box.left + box.right) / 2)) return index;
  }
  return text.length;
}

/** Measure the unfocused draft before focus can change the scroll offset or keyboard geometry. */
export function draftCaretAt(input: HTMLTextAreaElement, x: number, y: number) {
  if (!input.value || typeof Intl.Segmenter !== "function") return null;
  const style = getComputedStyle(input);
  const rect = input.getBoundingClientRect();
  const mirror = document.createElement("div");
  for (const key of [
    "font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-kerning",
    "font-variant", "font-feature-settings", "line-height", "letter-spacing", "word-spacing",
    "text-indent", "text-transform", "text-align", "direction", "tab-size", "word-break",
    "overflow-wrap", "padding", "border-width", "border-style", "-webkit-text-size-adjust",
  ]) mirror.style.setProperty(key, style.getPropertyValue(key));
  Object.assign(mirror.style, {
    position: "fixed", visibility: "hidden", pointerEvents: "none", margin: "0",
    boxSizing: "border-box", width: rect.width + "px", whiteSpace: "pre-wrap",
    left: rect.left - input.scrollLeft + "px", top: rect.top - input.scrollTop + "px",
  });
  const text = document.createTextNode(input.value);
  mirror.append(text);
  document.body.append(mirror);
  try {
    const firstTop = mirror.getBoundingClientRect().top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
    // Keep one text node intact so kerning and soft wraps match the textarea.
    const range = document.createRange();
    return chatCaretOffset(input.value, x, y, firstTop, parseFloat(style.lineHeight), (start, end) => {
      range.setStart(text, start);
      range.setEnd(text, end);
      return range.getBoundingClientRect();
    });
  } finally {
    mirror.remove();
  }
}
