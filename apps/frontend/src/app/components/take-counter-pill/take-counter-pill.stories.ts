import type { Meta, StoryObj } from '@storybook/angular';
import { TakeCounterPill } from './take-counter-pill';

const meta: Meta<TakeCounterPill> = {
  title: 'Components/TakeCounterPill',
  component: TakeCounterPill,
  tags: ['autodocs'],
  argTypes: { count: { control: 'number' } },
};

export default meta;
type Story = StoryObj<TakeCounterPill>;

export const Ahead: Story = { args: { count: 2 } };
export const Behind: Story = { args: { count: -1 } };
export const Even: Story = { args: { count: 0 } };
export const Big: Story = { args: { count: -12 } };
