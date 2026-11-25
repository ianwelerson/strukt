// The keep rule on its own: what a change loses, and the user's words that allow it.
import { assert, test } from 'orca/testing';
import { askedFor, losses } from '../src/worker/keep';

const before = {
  id: 'ops',
  description: 'Ops',
  vars: { range: '24h', env: 'prod' },
  controls: [
    { var: 'range', type: 'range' },
    { var: 'env', type: 'select' },
  ],
  sources: { deploys: { server: 'acme-ops', tool: 'list_deploys', link: 'url' } },
  widgets: [
    { id: 'count', type: 'stat', props: { label: 'Deploys', link: 'x' }, data: { source: 'deploys' } },
    {
      id: 'table',
      type: 'table',
      props: { columns: [{ field: 'a' }, { field: 'b' }, { field: 'c' }] },
      data: { source: 'deploys' },
    },
  ],
};

test('a change that only adds or edits loses nothing', () => {
  const after = structuredClone(before) as typeof before;
  after.widgets[0]!.props.label = 'Shipped';
  after.widgets.push({
    id: 'new',
    type: 'stat',
    props: { label: 'New', link: '' },
    data: { source: 'deploys' },
  });
  assert.deepEqual(losses(before, after), []);
});

test('each removed or dropped part is named', () => {
  const after = structuredClone(before) as Record<string, unknown> & typeof before;
  after.widgets = [
    { id: 'count', type: 'stat', props: { label: 'Deploys' } as never, data: { source: 'deploys' } },
  ];
  delete (after.sources.deploys as Record<string, unknown>).link;
  delete (after.vars as Record<string, unknown>).env;
  after.controls = [after.controls[0]!];
  delete (after as Record<string, unknown>).description;
  assert.deepEqual(losses(before, after), [
    'props.link of the widget count ("Deploys")',
    'the widget table',
    'link of the source deploys',
    'the var env',
    'the control env',
    "the dashboard's description",
  ]);
});

test('fewer columns in a table is a loss', () => {
  const after = structuredClone(before);
  after.widgets[1]!.props = { columns: [{ field: 'a' }] } as never;
  assert.deepEqual(losses(before, after), ['2 of 3 columns of the widget table']);
});

test('a removal needs the user’s own words', () => {
  const words = ['Deploys this week', 'Drop the table and keep the rest'];
  assert.equal(askedFor('drop the table', words), true);
  assert.equal(askedFor('“Drop the table.”', words), true);
  assert.equal(askedFor('remove the table', words), false);
  assert.equal(askedFor('the', words), false);
  assert.equal(askedFor(undefined, words), false);
});
