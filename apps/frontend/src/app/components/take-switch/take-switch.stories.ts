import type { Meta, StoryObj } from '@storybook/angular';
import { TakeSwitch } from './take-switch';

const meta: Meta<TakeSwitch> = {
  title: 'Components/TakeSwitch',
  component: TakeSwitch,
  tags: ['autodocs'],
  argTypes: { on: { control: 'boolean' } },
};

export default meta;
type Story = StoryObj<TakeSwitch>;

export const Off: Story = { args: { on: false } };
export const On: Story = { args: { on: true } };
