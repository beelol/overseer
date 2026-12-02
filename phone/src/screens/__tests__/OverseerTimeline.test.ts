import { timeline, type Snapshot } from '@/screens/overseer/timeline';

const snapshot: Snapshot = {
  id: 'os-1',
  messages: [
    { id: 'm-1', seq: 1, ts: 10, source: 'owner', surface: 'vscode', text: 'What is everyone doing?' },
    { id: 'm-2', seq: 2, ts: 20, source: 'overseer', text: 'Two agents are going.' },
    { id: 'm-3', seq: 3, ts: 30, source: 'overseer', text: 'One needs your answer.' },
    { id: 'm-5', seq: 5, ts: 50, source: 'owner', surface: 'phone', text: 'Thanks' },
  ],
  proposals: [{ id: 'p-1', ts: 40, lines: ['Send the detail'], state: 'open' }],
  cards: [{ id: 'p-0', ts: 5, lines: ['Old proposal'], state: 'yes', result: 'Done.' }, { id: 'p-1', ts: 40, lines: ['Send the detail'], state: 'open' }],
};

test('messages and cards in the order they happened, each proposal once', () => {
  expect(timeline(snapshot).map((item) => item.key)).toEqual([
    'overseer.proposal.p-0',
    'overseer.message.m-1',
    'overseer.message.m-2',
    'overseer.message.m-3',
    'overseer.proposal.p-1',
    'overseer.message.m-5',
  ]);
});

test("the owner's messages are bubbles; Overseer's mark sits on the last of consecutive replies", () => {
  const items = timeline(snapshot);
  const owner = items.find((item) => item.key === 'overseer.message.m-5');
  expect(owner?.kind === 'owner' && owner.row.label).toBe('You · phone');
  const replies = items.filter((item) => item.kind === 'overseer');
  expect(replies.map((item) => item.kind === 'overseer' && item.avatar)).toEqual([false, true]);
});

test('nothing loaded is nothing to show', () => {
  expect(timeline(null)).toEqual([]);
});
