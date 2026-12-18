import { describe, expect, it } from 'vitest';
import { schema } from '../../src/schema/index.js';
import { toDocx } from '../../src/export/index.js';
import { fromDocx } from '../../src/import/index.js';
import { docTabs, tabAt, enterFromTitle } from '../../src/editor/doc-tabs.js';
import { EditorState, TextSelection } from 'prosemirror-state';

const tab = (title: string, level = 1, id: string | null = null) =>
  schema.nodes['doc_tab']!.create({ id, level }, schema.text(title));
const p = (t: string) => schema.nodes['paragraph']!.create(null, schema.text(t));

describe('document tabs', () => {
  const doc = schema.nodes['doc']!.createChecked(null, [
    tab('One', 1, 'a'), p('first'), tab('Sub', 2, 'b'), p('second'), tab('Two', 1), p('third'),
  ]);

  it('each tab owns everything up to the next tab', () => {
    const tabs = docTabs(doc);
    expect(tabs.map((t) => [t.title, t.level])).toEqual([['One', 1], ['Sub', 2], ['Two', 1]]);
    expect(tabs[0]!.from).toBe(0);
    expect(tabs[0]!.to).toBe(tabs[1]!.from);
    expect(tabs[2]!.to).toBe(doc.content.size);
    expect(tabs[2]!.id).toMatch(/^tab-\d+$/);
  });

  it('finds the tab holding a position', () => {
    const tabs = docTabs(doc);
    expect(tabAt(tabs, tabs[1]!.from + 1)?.title).toBe('Sub');
    expect(tabAt(tabs, doc.content.size - 1)?.title).toBe('Two');
  });

  it('a doc without tabs has none', () => {
    expect(docTabs(schema.nodes['doc']!.createChecked(null, [p('x')]))).toEqual([]);
  });

  it('survives a docx round trip with its level', async () => {
    const back = await fromDocx(await toDocx(doc));
    const tabs = docTabs(back);
    expect(tabs.map((t) => [t.title, t.level])).toEqual([['One', 1], ['Sub', 2], ['Two', 1]]);
  });

  it('Enter in a title goes to the body and never adds a tab', () => {
    for (const d of [doc, schema.nodes['doc']!.createChecked(null, [tab('One', 1, 'a'), tab('Two', 1, 'c')])]) {
      let state = EditorState.create({ doc: d, selection: TextSelection.create(d, 2) });
      expect(enterFromTitle(state, (tr) => { state = state.apply(tr); })).toBe(true);
      expect(docTabs(state.doc).map((t) => t.title)).toEqual(docTabs(d).map((t) => t.title));
      expect(state.selection.$head.parent.type.name).toBe('paragraph');
      expect(state.selection.head).toBeLessThan(docTabs(state.doc)[1]!.pos);
    }
  });
});
