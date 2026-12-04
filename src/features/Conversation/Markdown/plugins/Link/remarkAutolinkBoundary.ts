import { visit } from 'unist-util-visit';

/**
 * Characters that never belong to a bare URL in running prose: CJK ideographs,
 * kana, hangul, CJK symbols/punctuation (、。「」…), fullwidth forms (，；：！？（）),
 * double curly quotes and the ellipsis. GFM only ends a bare URL at whitespace
 * or `<`, so `…/pull/866，头提交` is swallowed whole and 404s when clicked.
 */
const URL_BOUNDARY = /[…“”⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/;

/**
 * Re-cut GFM literal autolinks (`https://…` written without brackets) at the
 * first CJK character or fullwidth punctuation. The cut-off tail is put back
 * as plain text after the link. Explicit `[text](url)` links and `<url>`
 * autolinks are untouched.
 */
export const remarkAutolinkBoundary = () => (tree: any) => {
  visit(tree, 'link', (node: any, index, parent: any) => {
    if (!parent || index === undefined) return;
    if (node.children?.length !== 1) return;

    const child = node.children[0];
    if (child.type !== 'text' || child.value !== node.url) return;
    if (!/^https?:\/\//i.test(node.url)) return;
    // `<url>` autolinks are delimited by the author; keep them as written.
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (typeof start === 'number' && typeof end === 'number' && end - start !== node.url.length) {
      return;
    }

    const cut = node.url.search(URL_BOUNDARY);
    if (cut < 0) return;

    const head = node.url.slice(0, cut);
    const tail = node.url.slice(cut);
    // Nothing usable before the boundary (`https://，`): leave it as plain text.
    if (!/^https?:\/\/[^\s/]/i.test(head)) {
      parent.children.splice(index, 1, { type: 'text', value: node.url });
      return index + 1;
    }

    node.url = head;
    child.value = head;
    parent.children.splice(index + 1, 0, { type: 'text', value: tail });
    return index + 2;
  });
};
