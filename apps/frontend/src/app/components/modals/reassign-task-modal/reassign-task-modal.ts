import { Component, input, output, signal, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Modal } from '../modal/modal';
import { DidditMenu } from '../../../directives/diddit-menu.directive';
import type { Child } from '@st44/types';
import { isDesktopSignal } from '../../../utils/desktop-query';

/**
 * Reassign Task Modal
 *
 * Allows users to reassign a task assignment to someone else: a child or, since ST-3469,
 * one of the household's adults (Stig's decision 4 for chores for parents).
 *
 * Emits the selected child ID when reassignment is confirmed.
 */
@Component({
  selector: 'app-reassign-task-modal',
  imports: [Modal, DidditMenu, FormsModule],
  templateUrl: './reassign-task-modal.html',
  styleUrl: './reassign-task-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReassignTaskModal {
  /** Popup rule 4 is desktop-only: on the phone the main action still waits for a valid form */
  protected readonly desktop = isDesktopSignal();
  /** The desktop menu's chip after an adult's name, the same word as the assignee picker's */
  protected readonly adultChip = $localize`:@@assignee.adultChip:Voksen`;
  /**
   * Whether the modal is open
   */
  open = input<boolean>(false);

  /**
   * Task/assignment name for display
   */
  taskName = input<string>('');

  /**
   * Current child ID (to exclude from selection)
   */
  currentChildId = input<string | null>(null);

  /**
   * Who can take the chore: the children first, then the adults (isAdult)
   */
  children = input<Child[]>([]);

  /**
   * Event emitted when modal should close
   */
  closeRequested = output<void>();

  /**
   * Event emitted when reassignment is confirmed
   */
  reassigned = output<string>();

  /**
   * Selected child ID
   */
  protected selectedChildId = signal<string | null>(null);

  /**
   * Error message
   */
  protected error = signal<string | null>(null);

  /**
   * Handle child selection change
   */
  protected onChildChange(childId: string): void {
    this.selectedChildId.set(childId);
    this.error.set(null);
  }

  /**
   * Handle form submission
   */
  protected onSubmit(): void {
    const childId = this.selectedChildId();

    // ST-1430 rule 4: the action is never pale — it is checked on the press, and the
    // error shows under the field (the login page's pattern).
    if (!childId) {
      this.error.set($localize`:@@reassignModal.chooseChildError:Velg hvem som skal ha oppgaven`);
      return;
    }

    this.reassigned.emit(childId);
    this.selectedChildId.set(null);
    this.error.set(null);
  }

  /**
   * Handle cancel/close
   */
  protected onCancel(): void {
    this.selectedChildId.set(null);
    this.error.set(null);
    this.closeRequested.emit();
  }
}
