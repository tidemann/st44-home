import { type Meta, type StoryObj } from '@storybook/angular';
import { UndoSheet } from './undo-sheet';

const meta: Meta<UndoSheet> = {
  title: 'Components/Poeng/UndoSheet',
  component: UndoSheet,
  tags: ['autodocs'],
  argTypes: {
    text: {
      control: 'text',
      description: 'Message for the removed chore (required)',
    },
    undo: { action: 'undo', description: 'Tapped «Angre»' },
    gone: { action: 'gone', description: 'The timeout expired' },
  },
  decorators: [
    () => ({
      template: `<div style="max-width: 342px; padding: 16px; background: #f6f6f4;"><story /></div>`,
    }),
  ],
};

export default meta;
type Story = StoryObj<UndoSheet>;

export const Default: Story = {
  args: { text: 'Fjernet: Rydde rommet' },
};

/** The message is cut to two lines with an ellipsis. */
export const LongTitle: Story = {
  args: {
    text: 'Fjernet: Rydde rommet og støvsuge hele andre etasje før besøket kommer på lørdag kveld',
  },
};
