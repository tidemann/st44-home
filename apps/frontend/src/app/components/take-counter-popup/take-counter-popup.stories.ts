import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { TakeCounterService, type TakeCounters } from '../../services/take-counter.service';
import { TakeCounterPopup } from './take-counter-popup';

const COUNTERS: TakeCounters = {
  taskId: '00000000-0000-4000-8000-000000000001',
  since: '2026-12-02T09:00:00.000Z',
  total: 12,
  rows: [
    { childId: '00000000-0000-4000-8000-0000000000e2', name: 'Jonas', done: 6, counter: 2 },
    { childId: '00000000-0000-4000-8000-0000000000e3', name: 'Mathea', done: 4, counter: 0 },
    { childId: '00000000-0000-4000-8000-0000000000e1', name: 'Emma', done: 2, counter: -2 },
  ],
};

const meta: Meta<TakeCounterPopup> = {
  title: 'Components/TakeCounterPopup',
  component: TakeCounterPopup,
  tags: ['autodocs'],
  decorators: [
    applicationConfig({
      providers: [
        {
          provide: TakeCounterService,
          useValue: {
            counters: async () => COUNTERS,
            reset: async () => ({
              ...COUNTERS,
              rows: COUNTERS.rows.map((row) => ({ ...row, done: 0, counter: 0 })),
            }),
          },
        },
      ],
    }),
  ],
  argTypes: {
    householdId: { control: 'text' },
    taskId: { control: 'text' },
    taskName: { control: 'text' },
    turnName: { control: 'text' },
    canReset: { control: 'boolean' },
  },
  args: {
    householdId: 'h-1',
    taskId: COUNTERS.taskId,
    taskName: 'Tømme oppvaskmaskinen',
    turnName: 'Emma',
  },
};

export default meta;
type Story = StoryObj<TakeCounterPopup>;

/** A parent: «Nullstill tellerne» under the list */
export const Parent: Story = { args: { canReset: true } };

/** A child sees the same list, without the reset */
export const Child: Story = { args: { canReset: false } };
