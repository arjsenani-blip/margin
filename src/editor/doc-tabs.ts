/**
 * Google Docs-style document tabs.
 *
 * A tab is a flat `doc_tab` title paragraph at doc level; it owns everything
 * up to the next `doc_tab`. Subtabs are `doc_tab`s with a higher `level`.
 * The active tab is simply the one holding the caret, so jumping anywhere
 * (outline, find, undo) shows the right tab with no extra state. Every other
 * tab's top-level nodes get a node decoration that hides them.
 */

import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { newHeadingId } from '../schema/ids.js';

export interface DocTab {
  id: string;
  title: string;
  level: number;
  /** Position of the tab's `doc_tab` node. */
  pos: number;
  /** Range the tab owns. The first tab also owns anything above it. */
  from: number;
  to: number;
}

export const DOC_TAB_CHANGE_EVENT = 'pmd-doc-tab-change';

export function docTabs(doc: PMNode): DocTab[] {
  const tabs: DocTab[] = [];
  doc.forEach((node, offset, index) => {
    if (node.type.name !== 'doc_tab') return;
    tabs.push({
      id: (node.attrs['id'] as string | null) ?? `tab-${index}`,
      title: node.textContent,
      level: node.attrs['level'] as number,
      pos: offset,
      from: offset,
      to: doc.content.size,
    });
  });
  for (let i = 0; i < tabs.length; i++) {
    if (i + 1 < tabs.length) tabs[i]!.to = tabs[i + 1]!.pos;
  }
  if (tabs.length) tabs[0]!.from = 0;
  return tabs;
}

/** The tab holding `pos` (last tab for the doc end), or null when untabbed. */
export function tabAt(tabs: DocTab[], pos: number): DocTab | null {
  for (const t of tabs) if (pos >= t.from && pos < t.to) return t;
  return tabs[tabs.length - 1] ?? null;
}

/** End of a tab together with its subtabs. */
function subtreeEnd(tabs: DocTab[], tab: DocTab): number {
  const i = tabs.indexOf(tab);
  let end = tab.to;
  for (let j = i + 1; j < tabs.length && tabs[j]!.level > tab.level; j++) end = tabs[j]!.to;
  return end;
}

interface TabsState {
  activeId: string | null;
  sig: string;
  deco: DecorationSet;
}

export const docTabsKey = new PluginKey<TabsState>('docTabs');

function build(state: EditorState): TabsState {
  const tabs = docTabs(state.doc);
  const active = tabAt(tabs, state.selection.head);
  const sig = active ? `${active.id}|${tabs.map((t) => t.id).join(',')}` : '';
  if (!active) return { activeId: null, sig, deco: DecorationSet.empty };
  const decos: Decoration[] = [];
  state.doc.forEach((node, offset) => {
    if (offset >= active.from && offset < active.to) return;
    decos.push(Decoration.node(offset, offset + node.nodeSize, { class: 'pmd-tab-hidden' }));
  });
  return { activeId: active.id, sig, deco: DecorationSet.create(state.doc, decos) };
}

export function activeTabId(state: EditorState): string | null {
  return docTabsKey.getState(state)?.activeId ?? null;
}

/** Cmd+A selects only the active tab, so select-all + delete can't wipe the
 *  hidden ones. */
function selectActiveTab(state: EditorState, dispatch?: EditorView['dispatch']): boolean {
  const tabs = docTabs(state.doc);
  const tab = tabAt(tabs, state.selection.head);
  if (!tab) return false;
  if (dispatch) {
    const sel = TextSelection.between(state.doc.resolve(tab.from), state.doc.resolve(tab.to), 1);
    dispatch(state.tr.setSelection(sel));
  }
  return true;
}

export function docTabsPlugin(): Plugin<TabsState> {
  return new Plugin<TabsState>({
    key: docTabsKey,
    state: {
      init: (_c, state) => build(state),
      apply(tr, prev, _old, state) {
        if (!tr.docChanged && !tr.selectionSet) return prev;
        const next = build(state);
        // Same tabs, same active tab: keep the mapped set (identical result,
        // and the common typing path).
        if (next.sig === prev.sig && tr.docChanged) {
          return { ...prev, deco: prev.deco.map(tr.mapping, tr.doc) };
        }
        return next.sig === prev.sig ? prev : next;
      },
    },
    props: {
      decorations: (state) => docTabsKey.getState(state)?.deco ?? null,
      handleKeyDown(view, e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
          return enterFromTitle(view.state, view.dispatch);
        }
        if (e.key !== 'a' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return false;
        if (!docTabs(view.state.doc).length) return false;
        return selectActiveTab(view.state, view.dispatch);
      },
    },
    view: () => ({
      update(view, prevState) {
        if (activeTabId(view.state) !== activeTabId(prevState)) {
          view.dom.dispatchEvent(new CustomEvent(DOC_TAB_CHANGE_EVENT));
        }
      },
    }),
  });
}

/** Move the caret to the end of a tab's title and show it. */
export function selectTab(view: EditorView, id: string): void {
  const tab = docTabs(view.state.doc).find((t) => t.id === id);
  if (!tab) return;
  const node = view.state.doc.nodeAt(tab.pos)!;
  const sel = TextSelection.create(view.state.doc, tab.pos + 1, tab.pos + 1 + node.content.size);
  view.dispatch(view.state.tr.setSelection(sel).scrollIntoView());
  view.focus();
}

/** Add a tab at the end of the doc, or a subtab at the end of `parentId`'s
 *  subtabs. Turning tabs on wraps the existing content in "Tab 1". */
export function addTab(view: EditorView, parentId: string | null = null): string {
  const { schema } = view.state;
  const tabType = schema.nodes['doc_tab']!;
  const para = schema.nodes['paragraph']!;
  let tr = view.state.tr;
  if (!docTabs(tr.doc).length) {
    tr = tr.insert(0, tabType.create({ id: newHeadingId(), level: 1 }, schema.text('Tab 1')));
  }
  const tabs = docTabs(tr.doc);
  const parent = parentId ? tabs.find((t) => t.id === parentId) ?? null : null;
  const level = parent ? Math.min(3, parent.level + 1) : 1;
  const at = parent ? subtreeEnd(tabs, parent) : tr.doc.content.size;
  const title = level === 1 ? 'Untitled tab' : 'Untitled subtab';
  const id = newHeadingId();
  const tabNode = tabType.create({ id, level }, schema.text(title));
  tr = tr.insert(at, [tabNode, para.create()]);
  // Caret in the new tab's body: the tab shows, and the sidebar names it.
  tr.setSelection(TextSelection.create(tr.doc, at + tabNode.nodeSize + 1)).scrollIntoView();
  view.dispatch(tr);
  return id;
}

/** Set a tab's title (empty keeps the old one). */
export function renameTab(view: EditorView, id: string, title: string): void {
  const tab = docTabs(view.state.doc).find((t) => t.id === id);
  const text = title.trim();
  if (!tab || !text || text === tab.title) return;
  const node = view.state.doc.nodeAt(tab.pos)!;
  view.dispatch(view.state.tr.replaceWith(tab.pos + 1, tab.pos + 1 + node.content.size, view.state.schema.text(text)));
}

/** Enter in a tab title goes to the tab's body: it never splits the title
 *  into a second tab. */
export function enterFromTitle(state: EditorState, dispatch?: EditorView['dispatch']): boolean {
  const { $head } = state.selection;
  if ($head.parent.type.name !== 'doc_tab') return false;
  if (dispatch) {
    const after = $head.after(1);
    const next = state.doc.nodeAt(after);
    let tr = state.tr;
    if (!next || !next.isTextblock || next.type.name === 'doc_tab') {
      tr = tr.insert(after, state.schema.nodes['paragraph']!.create());
    }
    dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
  }
  return true;
}

/** Delete a tab, its subtabs and their content. */
export function deleteTab(view: EditorView, id: string): void {
  const tabs = docTabs(view.state.doc);
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  const end = subtreeEnd(tabs, tab);
  let tr = view.state.tr.delete(tab.from, end);
  if (tr.doc.childCount === 0) tr = tr.insert(0, view.state.schema.nodes['paragraph']!.create());
  // A first tab left with content above it gets that content; untitled
  // leftovers before the new first tab stay in it (tabAt covers from 0).
  const left = docTabs(tr.doc);
  const landing = left.find((t) => t.pos >= tab.from) ?? left[left.length - 1];
  const pos = landing ? landing.pos + 1 : 1;
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))));
  view.dispatch(tr.scrollIntoView());
}

/** Change a tab's nesting level by `delta` (-1 / +1), clamped 1..3. */
export function shiftTab(view: EditorView, id: string, delta: number): void {
  const tab = docTabs(view.state.doc).find((t) => t.id === id);
  if (!tab) return;
  const level = Math.min(3, Math.max(1, tab.level + delta));
  if (level === tab.level) return;
  view.dispatch(view.state.tr.setNodeAttribute(tab.pos, 'level', level));
}
