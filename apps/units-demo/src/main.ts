import './style.css';
import { UnitSelection } from '@pocketrts/units';

const units = { alive: [1, 1, 1, 1, 1, 1], uid: [11, 12, 13, 14, 15, 16] };
const selection = new UnitSelection(units);
selection.set([0, 2]);
let nextId = 17;
const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const roster = units.uid.map((_, slot) => {
  const node = document.createElement('button');
  node.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3">
    <path d="M32 4 55 11V30Q55 47 32 60Q9 47 9 30V11Z" fill="currentColor" fill-opacity=".15"/>
    <path d="M32 5V58M10 21H54" opacity=".35"/>
    <path class="check" d="m21 31 8 8 15-17" stroke-width="5"/>
  </svg><span></span>`;
  node.onclick = () => {
    selection.set([slot], 'toggle');
    render('Selection updated. Your saved group stays the same.');
  };
  document.querySelector('#roster')!.append(node);
  return node;
});

function render(message?: string): void {
  roster.forEach((node, slot) => {
    node.querySelector('span')!.textContent = '#' + units.uid[slot];
    node.setAttribute('aria-pressed', String(!!selection.marks[slot]));
  });
  const group = selection.group(1);
  document.querySelector('#total')!.textContent = selection.size + ' selected';
  document.querySelector('#members')!.textContent = group.map(i => '#' + units.uid[i]).join(' · ') || 'Empty';
  button('save').disabled = button('clear').disabled = button('replace').disabled = !selection.size;
  button('recall').disabled = !group.length;
  if (message) document.querySelector('#status')!.textContent = message;
}

button('save').onclick = () => { selection.assignGroup(1); render('Saved the selected IDs in group 1.'); };
button('clear').onclick = () => { selection.clear(); render('Selection cleared. Saved IDs are unchanged.'); };
button('recall').onclick = () => { selection.recallGroup(1); render('Recalled the surviving members of group 1.'); };
button('replace').onclick = () => {
  const slot = selection.slots[0], old = units.uid[slot];
  units.uid[slot] = nextId++;
  selection.prune();
  render(`#${old} left. #${units.uid[slot]} took the same slot and is outside the selection and group.`);
};
render();
