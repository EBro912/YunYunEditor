// Svelte action for <select>. A focused dropdown keeps the app's bare-key shortcuts off (its
// type-ahead would react to the same keys), and picking an option with the mouse leaves it
// focused — so after choosing a snap division, Space and the note keys did nothing until
// something else was clicked. Let go of focus after a pointer pick; keyboard users stepping
// through options with the arrow keys keep it.
export function releaseFocusOnPick(el: HTMLSelectElement): { destroy(): void } {
  let byPointer = false;
  const onPointerDown = () => {
    byPointer = true;
  };
  const onKeyDown = () => {
    byPointer = false;
  };
  const onChange = () => {
    if (byPointer) el.blur();
    byPointer = false;
  };
  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('keydown', onKeyDown);
  el.addEventListener('change', onChange);
  return {
    destroy() {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('keydown', onKeyDown);
      el.removeEventListener('change', onChange);
    },
  };
}
