import { Injectable, inject } from '@angular/core';
import { ApiService } from './api.service';

/** Everyone's +N/−N on one «Alle kan ta den» chore, counted since `since` */
export interface TakeCounters {
  taskId: string;
  since: string;
  total: number;
  rows: { childId: string; name: string; done: number; counter: number }[];
}

/** «Alle kan ta den» (ST-3957): «Hvem ligger foran?» and the parent's «Nullstill tellerne» */
@Injectable({ providedIn: 'root' })
export class TakeCounterService {
  private readonly api = inject(ApiService);

  counters(householdId: string, taskId: string): Promise<TakeCounters> {
    return this.api.get<TakeCounters>(`/households/${householdId}/tasks/${taskId}/take-counters`);
  }

  reset(householdId: string, taskId: string): Promise<TakeCounters> {
    return this.api.post<TakeCounters>(
      `/households/${householdId}/tasks/${taskId}/take-counters/reset`,
      {},
    );
  }
}
