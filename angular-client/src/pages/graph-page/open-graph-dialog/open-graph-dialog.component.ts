import { DialogRef } from '@angular/cdk/dialog';
import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, resource } from '@angular/core';
import { getSavedGraph, listSavedGraphs } from 'src/api/saved-graph.api';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { ToastService } from 'src/ui/toast/toast.service';
import { fromSavedJson, readGraphFile, SavedGraph } from 'src/utils/saved-graph.utils';

/** A graph as scylla-server lists it. */
interface ListedGraph {
  id: number;
  name: string;
  savedAt: number;
}

/**
 * Opens a graph saved as a file, as a picture or on this server; closes with it. Behind no flag, so switching off a way
 * to save never strands a graph saved that way.
 */
@Component({
  selector: 'open-graph-dialog',
  templateUrl: './open-graph-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, UiButtonDirective]
})
export class OpenGraphDialogComponent {
  private toast = inject(ToastService);
  protected ref = inject<DialogRef<SavedGraph>>(DialogRef);
  protected list = resource({ loader: () => json<ListedGraph[]>(listSavedGraphs()) });

  protected openFile(input: HTMLInputElement): void {
    const file = input.files?.[0];
    if (!file) return;
    this.open(readGraphFile(file));
    // So choosing the same file again is a change
    input.value = '';
  }

  protected openListed({ id, name }: ListedGraph): void {
    this.open(json<{ graph: unknown }>(getSavedGraph(id)).then(({ graph }) => ({ ...fromSavedJson(graph), title: name })));
  }

  private async open(graph: Promise<SavedGraph>): Promise<void> {
    try {
      this.ref.close(await graph);
    } catch (error) {
      this.toast.add({ severity: 'error', summary: "Couldn't open the graph", detail: (error as Error).message });
    }
  }
}

async function json<T>(request: Promise<Response>): Promise<T> {
  const response = await request;
  if (!response.ok) throw new Error(`scylla-server answered ${response.status}`);
  return response.json();
}
