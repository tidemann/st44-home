import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { ChoreRow } from './chore-row';
import { GroupLabel } from '../group-label/group-label';

/**
 * ChoreRow is the white 68 px chore card: checkbox, title over a who-and-when
 * line, then either the points in amber ink or a projected row action
 * (`[row-action]`, e.g. «Ferdig»). Overdue rows keep the white fill and get a
 * 2 px rust border; done rows show a green tick and say when ("Gjort 16.10").
 *
 * Part of the Diddit! Poeng look - Cards and rows.
 */
const meta: Meta<ChoreRow> = {
  title: 'Components/Poeng/ChoreRow',
  component: ChoreRow,
  tags: ['autodocs'],
  argTypes: {
    title: {
      control: 'text',
      description: 'Chore title (required)',
    },
    meta: {
      control: 'text',
      description: 'Who and when, e.g. "Mathea – I dag"',
    },
    adultName: {
      control: 'text',
      description: 'Adult name at the start of meta; gets a «Voksen» chip',
    },
    metaStrong: {
      control: 'text',
      description: 'Bold words before the meta line',
    },
    turn: {
      control: 'boolean',
      description: '«Etter tur» on Hjem: meta line and row action on a second line (ST-2180)',
    },
    overdue: {
      control: 'boolean',
      description: 'Rust border and rust meta line',
    },
    done: {
      control: 'boolean',
      description: 'Green tick instead of the empty box',
    },
    points: {
      control: 'text',
      description: 'Right-hand points text, e.g. "5 p" or "+10". Empty hides it',
    },
    counter: {
      control: 'number',
      description:
        '«Alle kan ta den» (ST-3957): +N / −N pill first on the grey line. Null hides it',
    },
    checkable: {
      control: 'boolean',
      description: 'The checkbox is a real control that completes the chore',
    },
    busy: {
      control: 'boolean',
      description: 'The checkbox is busy (request in flight)',
    },
    openable: {
      control: 'boolean',
      description: 'The title area is a button that opens the chore',
    },
    canDone: {
      control: 'boolean',
      description: 'Swipe right or choose «Merk som gjort»',
    },
    canSkip: {
      control: 'boolean',
      description: 'Swipe left or choose «Fjern denne gangen»',
    },
    menu: {
      control: 'boolean',
      description: 'Show the «⋯» menu button',
    },
    box: {
      control: 'boolean',
      description: 'Show the empty box for a row that is neither checkable nor done',
    },
    note: {
      control: 'object',
      description: 'Line under the row, e.g. { text: "Påminnelse sendt 16.49", tone: "done" }',
    },
    check: {
      action: 'check',
      description: 'Emitted when the checkbox is ticked',
    },
    open: {
      action: 'open',
      description: 'Emitted when the title area is tapped',
    },
    selectable: {
      control: 'boolean',
      description: 'Select mode: the whole row is one checkbox (ST-1343)',
    },
    selected: {
      control: 'boolean',
      description: 'Ticked in select mode',
    },
    pressable: {
      control: 'boolean',
      description:
        'A 500 ms touch press starts select mode; a 2 px Ink line shows while held (ST-1391)',
    },
    pick: {
      action: 'pick',
      description: 'Emitted when the row is tapped in select mode',
    },
    longPress: {
      action: 'longPress',
      description: "Emitted after a 500 ms touch press, with the card's top edge",
    },
  },
  args: {
    meta: '',
    overdue: false,
    done: false,
    points: '',
    checkable: false,
    busy: false,
    openable: false,
    note: null,
    selectable: false,
    selected: false,
    pressable: false,
  },
  decorators: [
    moduleMetadata({ imports: [GroupLabel] }),
    () => ({
      template: `<div style="max-width: 342px; padding: 16px; background: #f6f6f4;"><story /></div>`,
    }),
  ],
  parameters: {
    a11y: {
      config: {
        rules: [
          { id: 'color-contrast', enabled: true },
          { id: 'button-name', enabled: true },
        ],
      },
    },
  },
};

export default meta;
type Story = StoryObj<ChoreRow>;

/** Open chore, nothing ticked yet */
export const Open: Story = {
  args: {
    title: 'Rydde rommet',
    meta: 'Mathea – I dag',
  },
};

/** Parent: both swipe directions and all three menu actions. */
export const WithMenu: Story = {
  args: {
    title: 'Rydde rommet',
    meta: 'Mathea – I dag',
    checkable: true,
    openable: true,
    canDone: true,
    canSkip: true,
    menu: true,
  },
};

/** Child: may mark done, but not remove this occurrence or use the PC menu. */
export const ChildRightOnly: Story = {
  args: {
    title: 'Rydde rommet',
    meta: 'Mathea – I dag',
    canDone: true,
    canSkip: false,
    menu: false,
  },
};

/** A parent's chore: «Voksen» chip after the name, no points (ST-3442) */
export const AdultChore: Story = {
  args: {
    title: 'Vaske badet',
    meta: 'Kari – I dag',
    adultName: 'Kari',
  },
};

/** Open chore with its points on the right */
export const WithPoints: Story = {
  args: {
    title: 'Ta ut søpla',
    meta: 'Mathea – I dag',
    points: '5 p',
  },
};

/** Checkable: the box is a real button that completes the chore */
export const Checkable: Story = {
  args: {
    title: 'Ta ut søpla',
    meta: 'Mathea – I dag',
    points: '5 p',
    checkable: true,
  },
};

/** Checkable while the request is in flight */
export const Busy: Story = {
  args: {
    title: 'Ta ut søpla',
    meta: 'Mathea – I dag',
    points: '5 p',
    checkable: true,
    busy: true,
  },
};

/** Long title: wraps to at most 2 lines, then «…»; only then is the row taller than 68 px */
export const LongTitle: Story = {
  args: {
    title: 'Ta ut av oppvaskmaskinen og sett alt inn i skapet over vasken før middag',
    meta: 'Mathea – I dag',
    points: '5 p',
    checkable: true,
  },
};

/** Overdue: rust border and rust meta line */
export const Overdue: Story = {
  args: {
    title: 'Støvsuge stua',
    meta: 'Jonas – I går',
    points: '10 p',
    overdue: true,
  },
};

/** Done: green tick and when it was done */
export const Done: Story = {
  args: {
    title: 'Mate katten',
    meta: 'Gjort 16.10',
    points: '+10',
    done: true,
  },
};

/** Select mode, not ticked: the whole row is the checkbox (ST-1343) */
export const Selectable: Story = {
  args: {
    title: 'Dekke bord',
    meta: 'Gjentas – Mathea',
    points: '5 p',
    selectable: true,
  },
};

/** Select mode, ticked: Ink box with a white tick */
export const Selected: Story = {
  args: {
    title: 'Støvsuge stua',
    meta: 'Gjentas – Emma',
    points: '15 p',
    selectable: true,
    selected: true,
  },
};

/** Pressable: hold it 500 ms on a touch screen (device toolbar) to see the held line and the event */
export const Pressable: Story = {
  args: {
    title: 'Rydde rommet',
    meta: 'Gjentas – Jonas',
    points: '10 p',
    openable: true,
    pressable: true,
  },
};

/** Parent view: the title opens the chore for editing */
export const Openable: Story = {
  args: {
    title: 'Vaske opp',
    meta: 'Alle barn – Hver dag',
    points: '5 p',
    openable: true,
  },
};

/** A very long title wraps to 2 lines, then «…» */
export const LongTitleCut: Story = {
  args: {
    title: 'Rydde rommet, re opp senga og legge klærne i skittentøyskurven',
    meta: 'Mathea – I dag',
    points: '15 p',
  },
};

/** Child view: a projected «Ferdig» action instead of points */
export const WithRowAction: Story = {
  render: (args) => ({
    props: args,
    template: `
      <app-chore-row [title]="title" [meta]="meta" [overdue]="overdue">
        <button
          row-action
          type="button"
          [attr.aria-label]="'Merk som ferdig: ' + title"
          style="height: 36px; padding: 0 14px; border: 0; border-radius: 999px; background: var(--yellow); color: var(--ink); font-weight: 700;"
        >
          Ferdig
        </button>
      </app-chore-row>
    `,
  }),
  args: {
    title: 'Rydde rommet',
    meta: 'Mathea – I dag',
  },
};

/** «Minn på» went out (ST-1066 C): thumbs up + «Sendt», and the time stays in the row */
export const ReminderSent: Story = {
  render: (args) => ({
    props: args,
    template: `
      <app-chore-row [title]="title" [meta]="meta" [overdue]="true" [note]="note">
        <button row-action type="button" class="rbtn" disabled style="gap: 8px; padding: 0 12px; opacity: 1">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>
          Sendt
        </button>
      </app-chore-row>
    `,
  }),
  args: {
    title: 'Rydde rommet',
    meta: 'Jonas – I går',
    note: { text: 'Påminnelse sendt 16.49', tone: 'done' },
  },
};

/** «Minn på» did not go out: «Prøv igjen» and a rust line with a warning sign */
export const ReminderFailed: Story = {
  render: (args) => ({
    props: args,
    template: `
      <app-chore-row [title]="title" [meta]="meta" [overdue]="true" [note]="note">
        <button row-action type="button" class="rbtn">Prøv igjen</button>
      </app-chore-row>
    `,
  }),
  args: {
    title: 'Rydde rommet',
    meta: 'Jonas – I går',
    note: { text: 'Påminnelsen gikk ikke gjennom', tone: 'overdue' },
  },
};

/** A child's day: overdue, open and done groups together */
export const ChildDay: Story = {
  render: () => ({
    template: `
      <app-group-label label="Forfalt" [overdue]="true" />
      <app-chore-row title="Støvsuge stua" meta="I går" points="10 p" [overdue]="true" />
      <app-group-label label="I dag" right="2 igjen" />
      <app-chore-row title="Rydde rommet" meta="I dag" points="10 p" />
      <app-chore-row title="Ta ut søpla" meta="I dag" points="5 p" />
      <app-group-label label="Gjort i dag" />
      <app-chore-row title="Mate katten" meta="Gjort 07.45" points="+5" [done]="true" />
    `,
  }),
};

export const EtterTur: Story = {
  args: {
    title: 'Tømme oppvaskmaskinen',
    metaStrong: 'Emma',
    meta: 'har turen · neste: Jonas',
    points: '5 p',
    box: false,
  },
};

/** «Etter tur» on Hjem (ST-2180): title and points on line 1, the turn and «Minn på» on line 2 */
export const EtterTurHjem: Story = {
  render: (args) => ({
    props: args,
    template: `
      <app-chore-row [turn]="true" [title]="title" [metaStrong]="metaStrong" [meta]="meta" [points]="points" [checkable]="true">
        <button row-action type="button" class="rbtn">Minn på</button>
      </app-chore-row>
    `,
  }),
  args: {
    title: 'Tømme oppvaskmaskinen',
    metaStrong: 'Leon',
    meta: 'har turen · neste: Julie',
    points: '5 p',
  },
};

/** «Etter tur» on Hjem, sent: «Sendt» in the button and the time in a line under the row */
export const EtterTurHjemSendt: Story = {
  render: (args) => ({
    props: args,
    template: `
      <app-chore-row [turn]="true" [title]="title" [metaStrong]="metaStrong" [meta]="meta" [points]="points" [checkable]="true" [note]="note">
        <button row-action type="button" class="rbtn" disabled style="gap: 8px; padding: 0 12px; opacity: 1">Sendt</button>
      </app-chore-row>
    `,
  }),
  args: {
    title: 'Tømme oppvaskmaskinen',
    metaStrong: 'Leon',
    meta: 'har turen · neste: Julie',
    points: '5 p',
    note: { text: 'Påminnelse sendt 16.49', tone: 'done' },
  },
};

/** «Alle kan ta den»: ahead, green «+2» */
export const CounterAhead: Story = {
  args: {
    title: 'Tømme oppvaskmaskinen',
    meta: 'Din tur – 5 poeng',
    points: '5 p',
    counter: 2,
  },
};

/** «Alle kan ta den»: behind, red «−1» */
export const CounterBehind: Story = {
  args: {
    title: 'Tømme oppvaskmaskinen',
    meta: 'Leon sin tur – du kan ta den',
    points: '5 p',
    counter: -1,
  },
};

/** «Alle kan ta den»: even, grey «0» */
export const CounterEven: Story = {
  args: {
    title: 'Tømme oppvaskmaskinen',
    meta: 'Din tur – 5 poeng',
    points: '5 p',
    counter: 0,
  },
};
