import './style.css';
import { defineSync, SnapshotReplica, SnapshotWriter } from '@pocketrts/sync';
import { packState, unpackState } from '@pocketrts/sync/save';

const world = { cells: new Uint8Array(16) };
world.cells.set([1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 0, 0, 0, 1]);
const display = { cells: new Uint8Array(16) };
const schema = defineSync<typeof world>({ arrays: { cells: {} } });
const writer = new SnapshotWriter(schema, world);
const replica = new SnapshotReplica(schema, display);
let save: Uint8Array | undefined;
const copy = document.querySelector('#copy')!;
const status = document.querySelector('#status')!;
const tiles = Array.from(world.cells, (_, index) => {
  const tile = document.createElement('button');
  tile.setAttribute('aria-label', 'Depot ' + (index + 1));
  tile.onclick = () => {
    world.cells[index] ^= 1;
    render('Edited tile ' + (index + 1) + '.');
  };
  document.querySelector('#source')!.append(tile);
  const mirror = document.createElement('span');
  copy.append(mirror);
  return { tile, mirror };
});

function render(message: string): void {
  let pending = 0;
  const filled: number[] = [];
  tiles.forEach(({ tile, mirror }, i) => {
    const dirty = world.cells[i] !== display.cells[i];
    if (dirty) pending++;
    tile.classList.toggle('dirty', dirty);
    tile.classList.toggle('stock', !!world.cells[i]);
    tile.setAttribute('aria-pressed', String(!!world.cells[i]));
    mirror.classList.toggle('stock', !!display.cells[i]);
    if (display.cells[i]) filled.push(i + 1);
  });
  copy.setAttribute('aria-label', 'Replica depots at tiles ' + (filled.join(', ') || 'none'));
  status.textContent = message + (pending ? ` Pending changes highlighted in gold (${pending}).` : ' Both maps match.');
}

function send(): void {
  const { snapshot, transfer } = writer.write();
  const bytes = snapshot.arrays.length ? snapshot.arrays[3] : 0;
  const label = snapshot.seq ? 'Delta ' + snapshot.seq : 'Full snapshot';
  replica.apply(structuredClone(snapshot, { transfer }));
  document.querySelector('#sequence')!.textContent = label;
  document.querySelector('#bytes')!.textContent = bytes + ' / 16 B';
  document.querySelector<HTMLMeterElement>('#payload')!.value = bytes;
  render(`${label} applied, ${bytes} bytes of array data.`);
}

document.querySelector('button#send')!.addEventListener('click', send);
document.querySelector('#full')!.addEventListener('click', () => { writer.reset(); send(); });
const restore = document.querySelector<HTMLButtonElement>('#restore')!;
document.querySelector('#save')!.addEventListener('click', () => {
  save = packState(world);
  restore.disabled = false;
  render('Simulation saved in this tab.');
});
restore.onclick = () => {
  world.cells.set((unpackState(save!) as typeof world).cells);
  render('Simulation restored. Send any changes to the replica.');
};
send();
