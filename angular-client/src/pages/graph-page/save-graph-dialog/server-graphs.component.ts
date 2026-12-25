import { ChangeDetectionStrategy, Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { getSavedGraph, listSavedGraphs, saveGraph } from 'src/api/saved-graph.api';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { ToastService } from 'src/ui/toast/toast.service';
import { fromWire, GraphSnapshot, toWire } from 'src/utils/graph-snapshot.utils';
import type { GraphToSave } from './save-graph-dialog.component';

/** A graph as scylla-server lists it. */
interface SavedGraphSummary {
  id: number;
  name: string;
  savedAt: number;
}

/** The graphs saved on this scylla-server, and a field to save the one on screen under a name. */
@Component({
  selector: 'server-graphs',
  templateUrl: './server-graphs.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, UiButtonDirective, UiInputDirective]
})
export class ServerGraphsComponent implements OnInit {
  private toast = inject(ToastService);
  readonly graph = input.required<GraphToSave>();
  readonly opened = output<GraphSnapshot>();
  protected readonly name = signal('');
  protected readonly saving = signal(false);
  /** Undefined until loaded, null if the server can't give them. */
  protected readonly graphs = signal<SavedGraphSummary[] | null | undefined>(undefined);

  ngOnInit(): void {
    this.refresh();
  }

  protected async save(): Promise<void> {
    const name = this.name().trim();
    if (!name || this.saving() || !this.graph().hasData()) return;
    this.saving.set(true);
    try {
      await request(saveGraph(name, toWire(this.graph().snapshot())));
      this.toast.add({ severity: 'success', summary: 'Graph Saved', detail: name });
      this.name.set('');
      await this.refresh();
    } catch (error) {
      this.toast.add({ severity: 'error', summary: 'Save Failed', detail: (error as Error).message });
    }
    this.saving.set(false);
  }

  protected async open({ id, name }: SavedGraphSummary): Promise<void> {
    try {
      const { graph } = await request<{ graph: unknown }>(getSavedGraph(id));
      this.opened.emit({ ...fromWire(graph), title: name });
    } catch (error) {
      this.toast.add({ severity: 'error', summary: 'Open Failed', detail: (error as Error).message });
    }
  }

  private async refresh(): Promise<void> {
    this.graphs.set(await request<SavedGraphSummary[]>(listSavedGraphs()).catch(() => null));
  }

  protected formatSavedAt(ms: number): string {
    return new Date(ms).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
  }
}

/** The response's JSON; throws what the server said when it refuses. */
async function request<T>(sent: Promise<Response>): Promise<T> {
  const response = await sent;
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
