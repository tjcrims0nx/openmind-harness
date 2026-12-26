// Optional OpenUI equation fallback. remark-math already produced ordinary HAST
// text children. Preserve them: no KaTeX, HTML parsing or string rendering.
export default function rehypeTexSource() {
  return function transform(tree) {
    const pending = [tree];
    while (pending.length) {
      const node = pending.pop();
      const classes = node.properties?.className;
      if (node.type === 'element' && node.tagName === 'code' &&
          Array.isArray(classes) && classes.includes('language-math') &&
          (classes.includes('math-display') || classes.includes('math-inline'))) {
        // A non-language class keeps OpenUI from treating inline TeX as a
        // syntax-highlighted multiline code block. Ordinary fences stay intact.
        node.properties.className = [...classes.filter(c =>
          !['language-math', 'math-display', 'math-inline'].includes(c)), 'omh-tex-source'];
        node.properties.title = 'TeX source (typesetting unavailable)';
      }
      if (node.children) for (const child of node.children) pending.push(child);
    }
  };
}
