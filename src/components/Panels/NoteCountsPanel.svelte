<script lang="ts">
  import { activeLevel } from '../../lib/state/chartStore';
  import { editor } from '../../lib/state/editorStore';
  import { COLORS } from '../Chart/NoteRenderer';

  // Swatches reuse the canvas palette so the panel tracks any future recolor. Single/hold note
  // colors are lane-dependent on the canvas (purple edge lanes, green middle lanes) — show both
  // halves rather than picking one lane's color.
  const rows = [
    { key: 'single', label: 'Single', swatches: [COLORS.noteSingleEdge, COLORS.noteSingleMid] },
    { key: 'hold', label: 'Hold', swatches: [COLORS.noteHoldEdge, COLORS.noteHoldMid] },
    { key: 'rush', label: 'Rush', swatches: [COLORS.noteRush] },
  ] as const;

  const counts = $derived.by(() => {
    const lvl = $activeLevel;
    if (!lvl) return null;
    const sel = $editor.selection;
    const count = (arr: { id?: string }[]) => ({
      total: arr.length,
      selected: arr.reduce((acc, n) => acc + (n.id && sel.has(n.id) ? 1 : 0), 0),
    });
    return {
      single: count(lvl.SingleNotes),
      hold: count(lvl.HoldNotes),
      rush: count(lvl.RushNotes),
    };
  });
</script>

{#if !counts}
  <div class="empty">Select a level to see note counts.</div>
{:else}
  <table class="counts">
    <thead><tr><th>Type</th><th class="num">Count</th><th class="num">Selected</th></tr></thead>
    <tbody>
      {#each rows as r (r.key)}
        <tr>
          <td>
            <span class="swatches">
              {#each r.swatches as c (c)}<span class="swatch" style="background: {c}"></span>{/each}
            </span>
            {r.label}
          </td>
          <td class="num">{counts[r.key].total}</td>
          <td class="num">{counts[r.key].selected}</td>
        </tr>
      {/each}
      <tr class="total">
        <td>Total</td>
        <td class="num">{counts.single.total + counts.hold.total + counts.rush.total}</td>
        <td class="num">{counts.single.selected + counts.hold.selected + counts.rush.selected}</td>
      </tr>
    </tbody>
  </table>
{/if}

<style>
  .empty {
    color: var(--fg-mute);
    font-size: 11px;
  }
  .counts {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
  }
  .counts th {
    text-align: left;
    color: var(--fg-mute);
    border-bottom: var(--hairline);
    padding: 2px 4px;
    font-weight: 500;
  }
  .counts td {
    padding: 3px 4px;
    border-bottom: var(--hairline-soft);
    color: var(--fg);
  }
  .counts th.num,
  .counts td.num {
    text-align: right;
  }
  .counts td.num {
    font-family: var(--font-mono);
  }
  .total td {
    border-bottom: none;
    border-top: var(--hairline);
    font-weight: 600;
  }
  .swatches {
    display: inline-flex;
    gap: 2px;
    margin-right: 6px;
    vertical-align: middle;
  }
  .swatch {
    width: 8px;
    height: 8px;
    border-radius: 1px;
    display: inline-block;
  }
</style>
