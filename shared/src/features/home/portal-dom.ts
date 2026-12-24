// Only for elements owned by a portal template. Conditional controls use querySelector.
export function requiredElement<K extends keyof HTMLElementTagNameMap>(
  parent: ParentNode,
  selector: K
): HTMLElementTagNameMap[K]
export function requiredElement<T extends Element = HTMLElement>(
  parent: ParentNode,
  selector: string
): T
export function requiredElement(parent: ParentNode, selector: string) {
  const node = parent.querySelector(selector)
  if (!node) throw new Error('页面组件未能载入，请刷新后重试。')
  return node
}
